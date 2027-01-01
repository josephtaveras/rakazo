import { randomUUID } from "node:crypto";
import type { SpaceStoragePreferences } from "@rakazo/contracts";
import { DEFAULT_BROWSER_CACHE_RETENTION_DAYS } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { isOwnerRole } from "../billing/billing.js";
import type { PrismaClient } from "../database/client.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { requireSpaceOwner, SpaceOwnerRequiredError } from "./space-members.js";

type Scope = { spaceId: string; userId: string };
const values = { retentionDays: true, warningMiB: true, revision: true } as const;
const HISTORY_SLOTS = 20n;
const defaults: SpaceStoragePreferences = {
  retentionDays: DEFAULT_BROWSER_CACHE_RETENTION_DAYS,
  warningMiB: null,
  revision: null,
};

class StoragePreferencesChangedError extends ClientError {
  constructor() {
    super("CONFLICT", "Browser cache preferences changed. Reopen the editor and try again.");
  }
}

async function readPreferences(
  db: Pick<PrismaClient, "spaceBrowserCachePreference">,
  { spaceId, userId }: Scope,
): Promise<SpaceStoragePreferences> {
  return (
    (await db.spaceBrowserCachePreference.findUnique({
      where: { spaceId_userId: { spaceId, userId } },
      select: values,
    })) ?? defaults
  );
}

export async function browserCachePreferences(
  db: Pick<PrismaClient, "spaceMember" | "spaceBrowserCachePreference">,
  scope: Scope,
  expectedRevision?: SpaceStoragePreferences["revision"],
) {
  await requireSpaceOwner(db, scope);
  const saved = await readPreferences(db, scope);
  if (expectedRevision !== undefined && saved.revision !== expectedRevision) {
    throw new StoragePreferencesChangedError();
  }
  return saved;
}

export function saveBrowserCachePreferences(
  db: PrismaClient,
  { spaceId, userId }: Scope,
  input: SpaceStoragePreferences,
) {
  return withTransactionRetry(() =>
    db.$transaction(async (tx) => {
      // This row exists before the first save and role changes acquire the same row lock.
      const [member] = await tx.$queryRaw<Array<{ role: string }>>`
        SELECT "role" FROM "space_members" WHERE "spaceId" = ${spaceId} AND "userId" = ${userId}
        FOR UPDATE
      `;
      if (!member || !isOwnerRole(member.role)) throw new SpaceOwnerRequiredError();

      const where = { spaceId_userId: { spaceId, userId } };
      const row = await tx.spaceBrowserCachePreference.findUnique({
        where,
        select: { ...values, generation: true },
      });
      const { generation, ...current } = row ?? { ...defaults, generation: 0n };
      if (current.revision !== input.revision) throw new StoragePreferencesChangedError();
      const { retentionDays, warningMiB } = input;
      if (current.retentionDays === retentionDays && current.warningMiB === warningMiB) {
        return current;
      }

      const next = { retentionDays, warningMiB, revision: randomUUID() };
      const nextGeneration = generation + 1n;
      await tx.spaceBrowserCachePreference.upsert({
        where,
        create: { spaceId, userId, ...next, generation: nextGeneration },
        update: { ...next, generation: nextGeneration },
      });
      const slot = Number(generation % HISTORY_SLOTS);
      const entry = { ...next, generation: nextGeneration, changedAt: new Date() };
      await tx.spaceBrowserCacheHistory.upsert({
        where: { spaceId_userId_slot: { spaceId, userId, slot } },
        create: { spaceId, userId, slot, ...entry },
        update: entry,
      });
      return next;
    }),
  );
}

export async function browserCacheHistory(db: PrismaClient, { spaceId, userId }: Scope) {
  await requireSpaceOwner(db, { spaceId, userId });
  const rows = await db.spaceBrowserCacheHistory.findMany({
    where: { spaceId, userId },
    orderBy: { generation: "desc" },
    select: { ...values, changedAt: true },
  });
  return rows.map(({ changedAt, ...entry }) => ({ ...entry, changedAt: changedAt.toISOString() }));
}
