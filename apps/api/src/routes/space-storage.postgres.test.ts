import { randomUUID } from "node:crypto";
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

it.skipIf(!enabled)(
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
          createRouter({ prisma: db.prisma, home } as unknown as RouterDeps),
          { context: { actor } },
        ).spaceSettings;
        expect((await settings.storageTargets())?.bots).toContainEqual({
          id: botId,
          name: "Storage fixture",
        });
        const inventory = await settings.inspectStorage({ botId, mode: "inventory" });
        expect(inventory?.entries[0]).toMatchObject({ status: "measured", logicalBytes: "4" });
        const preview = await settings.inspectStorage({ botId, mode: "preview", retentionDays: 7 });
        expect(preview?.entries[0]).toMatchObject({ status: "candidate", logicalBytes: "4" });
        expect(JSON.stringify(preview)).not.toContain(directory.path);

        await system.spaceMember.update({
          where: { spaceId_userId: { spaceId, userId } },
          data: { role: "member" },
        });
        await expect(settings.storageTargets()).resolves.toBeNull();
        await expect(settings.inspectStorage({ botId, mode: "inventory" })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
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
