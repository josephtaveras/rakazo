import { randomUUID } from "node:crypto";
import { mkdir, mkdtempDisposable, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SpaceStorageInspectSchema, SpaceStorageReportSchema } from "@rakazo/contracts";
import {
  browserProfilePathForScreen,
  DEFAULT_DESKTOP_ENV,
} from "@rakazo/core/node/desktop-runtime";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  computerHomeKey,
  createDb,
  createRepos,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { LocalAgentHomeStore } from "./home.js";
import {
  inspectOwnedBrowserStorage,
  listOwnedBrowserStorageTargets,
  previewOwnedBrowserCaches,
} from "./home-browser-cache.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

describePostgres("owned local browser cache preview (PostgreSQL)", () => {
  const address = `cache-preview-${randomUUID()}@rakazo.test`;
  const memberId = randomUUID();
  const old = new Date("2000-01-01T00:00:00Z");
  const botInput = {
    description: "",
    instructions: "",
    notifyOnFinish: false,
    computerMode: "team",
  } as const;
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let identity: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let directory: Awaited<ReturnType<typeof mkdtempDisposable>>;
  let store: LocalAgentHomeStore;
  let organizationId: string;
  let botId: string;
  let memberBotId: string;
  let homeKey: string;
  let computerId: string;

  async function addCache(profileBotId: string) {
    const cache = path.join(
      store.pathFor(homeKey),
      path.posix.basename(DEFAULT_DESKTOP_ENV.browserProfilesDir),
      path.posix.basename(browserProfilePathForScreen(profileBotId)),
      "Default",
      "Cache",
    );
    await mkdir(cache, { recursive: true });
    const file = path.join(cache, "fixture");
    await writeFile(file, "data");
    await Promise.all([file, cache].map((entry) => utimes(entry, old, old)));
  }

  function preview(userId = identity.userId, selectedBotId = botId) {
    return previewOwnedBrowserCaches(
      store,
      db.prisma,
      { spaceId: identity.spaceId, userId, signal: new AbortController().signal },
      selectedBotId,
      { optedIn: true },
    );
  }

  beforeAll(async () => {
    db = createDb(runtimeUrl!);
    system = asSystem(db.prisma, "browser cache preview fixture");
    directory = await mkdtempDisposable(path.join(tmpdir(), "rakazo-browser-cache-pg-"));
    store = new LocalAgentHomeStore(directory.path);
    identity = await runAsSystem("browser cache preview owner", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    const { userId, spaceId } = identity;
    ({ organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } }));
    const actor = { userId, spaceId, email: address, isDeploymentOwner: false };
    const ownerBot = await runAsTenant(actor, () =>
      createRepos(db.prisma).createBot(actor, { ...botInput, name: "Cache owner bot" }),
    );
    botId = ownerBot.id;
    const linked = await system.bot.findUniqueOrThrow({
      where: { id: botId },
      select: { computer: true },
    });
    expect(linked.computer).toMatchObject({
      spaceId,
      userId,
      scope: "team",
      homeKey: computerHomeKey({ mode: "team", spaceId, userId }),
    });
    computerId = linked.computer!.id;
    homeKey = linked.computer!.homeKey;
    const member = { ...actor, userId: memberId, email: `${memberId}@rakazo.test` };
    await system.user.create({ data: { id: memberId, email: member.email, name: "Cache member" } });
    await system.member.create({
      data: {
        id: randomUUID(),
        userId: memberId,
        organizationId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await expect(
      system.spaceMember.findUniqueOrThrow({
        where: { spaceId_userId: { spaceId, userId: memberId } },
        select: { role: true },
      }),
    ).resolves.toEqual({ role: "member" });
    memberBotId = (
      await runAsTenant(member, () =>
        createRepos(db.prisma).createBot(member, { ...botInput, name: "Cache member bot" }),
      )
    ).id;
    await expect(
      system.bot.findUniqueOrThrow({ where: { id: memberBotId }, select: { computerId: true } }),
    ).resolves.toEqual({ computerId });
    await system.computer.update({
      where: { id: computerId },
      data: { state: "stopped", updatedAt: old },
    });
    await Promise.all([addCache(botId), addCache(memberBotId)]);
  });

  afterAll(async () => {
    try {
      await directory?.remove();
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        if (organizationId) await system.organization.deleteMany({ where: { id: organizationId } });
        await system.user.deleteMany({ where: { id: { in: [identity.userId, memberId] } } });
      }
    } finally {
      await db?.prisma.$disconnect();
      await db?.pool.end();
    }
  });

  it("previews the owner's bot on the repository-assigned local Team Computer", async () => {
    const result = await preview();
    expect(result.entries[0]).toMatchObject({
      relativePath: "Default/Cache",
      status: "candidate",
      logicalBytes: 4n,
    });
    expect(result.protectedProfileData).toBe(true);
  });

  it("denies a member and keeps the member's profile protected from the owner", async () => {
    for (const userId of [memberId, identity.userId]) {
      const result = await preview(userId, memberBotId);
      expect(result.entries.map((entry) => entry.reason)).toEqual(Array(3).fill("owner_required"));
    }
  });

  it("protects a live execution lease and permits a preview after it expires", async () => {
    const lease = await system.computerExecutionLease.create({
      data: { computerId, botId, runId: randomUUID(), expiresAt: new Date(Date.now() + 60_000) },
    });
    try {
      expect((await preview()).entries[0]?.reason).toBe("activity_unconfirmed");
      await system.computerExecutionLease.update({
        where: { id: lease.id },
        data: { expiresAt: old },
      });
      expect((await preview()).entries[0]?.status).toBe("candidate");
    } finally {
      await system.computerExecutionLease.delete({ where: { id: lease.id } });
    }
  });

  it("denies a previously authorized actor after owner membership is revoked", async () => {
    expect((await preview()).entries[0]?.status).toBe("candidate");
    const where = { spaceId_userId: { spaceId: identity.spaceId, userId: identity.userId } };
    await system.spaceMember.update({ where, data: { role: "member" } });
    try {
      expect((await preview()).entries.map((entry) => entry.reason)).toEqual(
        Array(3).fill("owner_required"),
      );
    } finally {
      await system.spaceMember.update({ where, data: { role: "owner" } });
    }
  });

  it("lists only storage targets owned by the actor", async () => {
    const { userId, spaceId } = identity;
    const result = await listOwnedBrowserStorageTargets(db.prisma, { userId, spaceId });
    expect(result?.bots).toContainEqual({ id: botId, name: "Cache owner bot" });
    expect(result?.bots.some(({ id }) => id === memberBotId)).toBe(false);
    await expect(
      listOwnedBrowserStorageTargets(db.prisma, { userId: memberId, spaceId }),
    ).resolves.toBeNull();
  });

  it("measures recent cache storage with a warning and keeps it out of the retention preview", async () => {
    const code = path.join(
      store.pathFor(homeKey),
      path.posix.basename(DEFAULT_DESKTOP_ENV.browserProfilesDir),
      path.posix.basename(browserProfilePathForScreen(botId)),
      "Default",
      "Code Cache",
    );
    await mkdir(code);
    onTestFinished(() => rm(code, { recursive: true, force: true }));
    await writeFile(path.join(code, "fixture"), Buffer.alloc(2 * 1024 * 1024, 1));
    const { userId, spaceId } = identity;
    const actor = { userId, spaceId, signal: new AbortController().signal };
    const inspect = async (mode: "inventory" | "preview") =>
      SpaceStorageReportSchema.parse(
        await inspectOwnedBrowserStorage(
          store,
          db.prisma,
          actor,
          SpaceStorageInspectSchema.parse({ botId, mode, warningMiB: 1 }),
        ),
      );
    const inventory = await inspect("inventory");
    expect(inventory.warningReached).toBe(true);
    expect(inventory.logicalBytes).toBe(String(2 * 1024 * 1024 + 4));
    expect(inventory.entries[1]).toMatchObject({
      relativePath: "Default/Code Cache",
      status: "measured",
    });
    const preview = await inspect("preview");
    expect(preview.warningReached).toBe(false);
    expect(preview.entries[0]).toMatchObject({ status: "candidate", logicalBytes: "4" });
    expect(preview.entries[1]).toMatchObject({ status: "protected", reason: "recent" });
  });
});
