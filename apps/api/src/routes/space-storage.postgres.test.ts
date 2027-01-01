import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtempDisposable, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { LocalAgentHomeStore } from "@rakazo/adapters";
import {
  browserProfilePathForScreen,
  DEFAULT_DESKTOP_ENV,
} from "@rakazo/core/node/desktop-runtime";
import {
  asSystem,
  createDb,
  createRepos,
  createSpaceForMember,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && url && migrationUrl && url !== migrationUrl;

it.skipIf(!enabled || (process.platform !== "darwin" && process.platform !== "linux"))(
  "serves the owner’s synthetic storage report through Settings and rejects revoked access",
  async () => {
    const db = createDb(url!);
    try {
      await using directory = await mkdtempDisposable(
        path.join(tmpdir(), "rakazo-settings-storage-"),
      );
      const system = asSystem(db.prisma, "storage Settings RPC fixture");
      const address = `storage-settings-${randomUUID()}@rakazo.test`;
      const identity = await runAsSystem("storage Settings owner", () =>
        provisionMessagingIdentity(db.prisma, { provider: "email", address }),
      );
      const { spaceId, userId } = identity;
      const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
      try {
        const actor = { spaceId, userId, email: address, isDeploymentOwner: false };
        const { id: botId } = await runAsTenant(actor, () =>
          createRepos(db.prisma).createBot(actor, {
            name: "Storage fixture",
            description: "",
            instructions: "",
            notifyOnFinish: false,
            computerMode: "team",
          }),
        );
        const { computer } = await system.bot.findUniqueOrThrow({
          where: { id: botId },
          select: { computer: { select: { id: true, homeKey: true } } },
        });
        const old = new Date("2000-01-01T00:00:00Z");
        await system.computer.update({
          where: { id: computer!.id },
          data: { state: "stopped", updatedAt: old },
        });
        const home = new LocalAgentHomeStore(directory.path);
        const cache = path.join(
          home.pathFor(computer!.homeKey),
          path.posix.basename(DEFAULT_DESKTOP_ENV.browserProfilesDir),
          path.posix.basename(browserProfilePathForScreen(botId)),
          "Default",
          "Cache",
        );
        await mkdir(cache, { recursive: true });
        const file = path.join(cache, "fixture");
        await writeFile(file, "data");
        await Promise.all([file, cache].map((entry) => utimes(entry, old, old)));
        const settings = createRouterClient(
          createRouter({ prisma: db.prisma, home, events: {} } as unknown as RouterDeps),
          { context: { actor } },
        ).spaceSettings;
        expect((await settings.storageTargets())?.bots).toContainEqual({
          id: botId,
          name: "Storage fixture",
        });
        const legacy = await settings.inspectStorage({ botId, mode: "inventory" });
        expect(
          legacy?.entries.map((entry) => entry.status === "protected" && entry.reason),
        ).toEqual(Array(3).fill("unsupported_scope"));
        await home.withRevisionWrite(computer!.homeKey, async () => {});
        const inventory = await settings.inspectStorage({ botId, mode: "inventory" });
        expect(inventory?.entries[0]).toMatchObject({ status: "measured", logicalBytes: "4" });
        const preview = await settings.inspectStorage({ botId, mode: "preview", retentionDays: 7 });
        expect(preview?.entries[0]).toMatchObject({ status: "candidate", logicalBytes: "4" });
        expect(JSON.stringify(preview)).not.toContain(directory.path);

        const defaults = await settings.storagePreferences();
        expect(defaults).toEqual({ retentionDays: 14, warningMiB: null, revision: null });
        await expect(
          settings.saveStoragePreferences({ ...defaults, retentionDays: 0 }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        await expect(
          settings.saveStoragePreferences({ ...defaults, warningMiB: 1.5 }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        const forgedScope = { ...defaults, spaceId: "another-space" };
        await expect(settings.saveStoragePreferences(forgedScope)).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        await writeFile(file, randomBytes(2 * 1024 * 1024));
        const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000);
        await Promise.all([file, cache].map((entry) => utimes(entry, eightDaysAgo, eightDaysAgo)));
        const saved = await settings.saveStoragePreferences({
          ...defaults,
          retentionDays: 7,
          warningMiB: 1,
        });
        await expect(
          settings.inspectStorage({ botId, mode: "preview", preferencesRevision: null }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        const continued = await settings.inspectStorage({
          botId,
          mode: "preview",
          preferencesRevision: saved.revision,
          retentionDays: 365,
        });
        expect(continued?.entries[0]).toMatchObject({ status: "candidate" });
        await expect(
          settings.inspectStorage({
            botId,
            mode: "inventory",
            preferencesRevision: saved.revision,
            warningMiB: 10,
          }),
        ).resolves.toMatchObject({ warningReached: true });

        await system.spaceMember.update({
          where: { spaceId_userId: { spaceId, userId } },
          data: { role: "member" },
        });
        await expect(settings.storageTargets()).resolves.toBeNull();
        await expect(settings.inspectStorage({ botId, mode: "inventory" })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        await expect(settings.storagePreferences()).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(settings.storageHistory()).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(
          settings.saveStoragePreferences({ ...saved, retentionDays: 30 }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        const hidden = await runAsTenant(actor, () =>
          db.prisma.spaceBrowserCacheHistory.findMany(),
        );
        expect(hidden).toEqual([]);
      } finally {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: organizationId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  },
);

it.skipIf(!enabled)(
  "isolates, serializes and bounds owner cache review preference history",
  async () => {
    const db = createDb(url!);
    const system = asSystem(db.prisma, "storage preference fixture");
    const address = `storage-history-${randomUUID()}@rakazo.test`;
    const peerEmail = `storage-peer-${randomUUID()}@rakazo.test`;
    const peerId = randomUUID();
    try {
      const { spaceId, userId } = await runAsSystem("storage preference owner", () =>
        provisionMessagingIdentity(db.prisma, { provider: "email", address }),
      );
      const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
      try {
        const owner = { spaceId, userId, email: address, isDeploymentOwner: false };
        const peer = { ...owner, userId: peerId, email: peerEmail };
        await system.user.create({ data: { id: peerId, email: peerEmail, name: "Review peer" } });
        await system.member.create({
          data: {
            id: randomUUID(),
            userId: peerId,
            organizationId,
            role: "member",
            createdAt: new Date(),
          },
        });
        await system.spaceMember.update({
          where: { spaceId_userId: { spaceId, userId: peerId } },
          data: { role: "owner" },
        });
        const sibling = await runAsSystem("create a synthetic sibling Space", () =>
          createSpaceForMember(db.prisma, {
            currentSpaceId: spaceId,
            userId,
            name: "Other storage Space",
          }),
        );
        const router = createRouter({ prisma: db.prisma, events: {} } as unknown as RouterDeps);
        const settingsFor = (actor: typeof owner) =>
          createRouterClient(router, { context: { actor } }).spaceSettings;
        const settings = settingsFor(owner);
        const defaults = await settings.storagePreferences();
        await expect(settings.saveStoragePreferences(defaults)).resolves.toEqual(defaults);
        await expect(settings.storageHistory()).resolves.toEqual([]);
        const attempts = await Promise.allSettled(
          [5, 6].map((retentionDays) =>
            settings.saveStoragePreferences({ ...defaults, retentionDays }),
          ),
        );
        expect(attempts.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
        expect(attempts).toContainEqual(
          expect.objectContaining({
            status: "rejected",
            reason: expect.objectContaining({ code: "CONFLICT" }),
          }),
        );
        expect(await settings.storageHistory()).toHaveLength(1);

        let previous = await settings.storagePreferences();
        for (let retentionDays = 30; retentionDays <= 54; retentionDays++) {
          previous = await settings.saveStoragePreferences({
            ...previous,
            retentionDays,
            warningMiB: 16,
          });
        }
        await expect(settings.saveStoragePreferences(previous)).resolves.toEqual(previous);
        const history = await settings.storageHistory();
        expect(history.map(({ retentionDays }) => retentionDays)).toEqual(
          Array.from({ length: 20 }, (_, i) => 54 - i),
        );
        expect(history[0]).toEqual({ ...previous, changedAt: expect.any(String) });
        const siblingActor = { ...owner, spaceId: sibling.id };
        for (const actor of [peer, siblingActor]) {
          const otherSettings = settingsFor(actor);
          await expect(otherSettings.storagePreferences()).resolves.toEqual(defaults);
          await expect(otherSettings.storageHistory()).resolves.toEqual([]);
          await expect(otherSettings.saveStoragePreferences(previous)).rejects.toMatchObject({
            code: "CONFLICT",
          });
          const rows = await runAsTenant(actor, () =>
            db.prisma.spaceBrowserCacheHistory.findMany({ where: { spaceId, userId } }),
          );
          expect(rows).toEqual([]);
          await otherSettings.saveStoragePreferences({ ...defaults, retentionDays: 45 });
        }
        const [erased, rewritten] = await runAsTenant(owner, () =>
          Promise.all([
            db.prisma.spaceBrowserCacheHistory.deleteMany({ where: { spaceId, userId } }),
            db.prisma.spaceBrowserCacheHistory.updateMany({
              where: { spaceId, userId, retentionDays: 53 },
              data: { warningMiB: 1 },
            }),
          ]),
        );
        expect([erased.count, rewritten.count]).toEqual([0, 0]);
        await system.spaceMember.delete({ where: { spaceId_userId: { spaceId, userId } } });
        await expect(settings.storagePreferences()).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await system.spaceBrowserCacheHistory.count({ where: { spaceId, userId } })).toBe(0);
        expect(await system.spaceBrowserCachePreference.count({ where: { spaceId, userId } })).toBe(
          0,
        );
        await system.spaceMember.create({
          data: {
            id: randomUUID(),
            spaceId,
            organizationId,
            userId,
            role: "owner",
            createdAt: new Date(),
          },
        });
        await expect(settings.storagePreferences()).resolves.toEqual(defaults);
        await expect(settings.saveStoragePreferences(previous)).rejects.toMatchObject({
          code: "CONFLICT",
        });
        await expect(settings.storageHistory()).resolves.toEqual([]);
        for (const actor of [peer, siblingActor]) {
          expect(await settingsFor(actor).storageHistory()).toHaveLength(1);
        }
      } finally {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: organizationId } });
        await system.user.deleteMany({ where: { id: { in: [userId, peerId] } } });
      }
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  },
);
