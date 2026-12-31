import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { AdapterContext } from "@rakazo/adapter-kit";
import type { SpaceStorageInspect, SpaceStorageReport } from "@rakazo/contracts";
import { StorageCacheDirectorySchema } from "@rakazo/contracts";
import {
  browserProfilePathForScreen,
  DEFAULT_DESKTOP_ENV,
} from "@rakazo/core/node/desktop-runtime";
import type { PrismaClient } from "@rakazo/db";
import { computerHomeKey, isOwnerRole, runAsTenant } from "@rakazo/db";
import type { LocalAgentHomeStore } from "./home.js";
import {
  CacheInventoryRefusal,
  inventoryCacheDirectory,
  localHomeDirectory,
  sameStorageEntry,
} from "./home-inventory.js";

const DAY_MS = 86_400_000;

type OwnerRef = Pick<AdapterContext, "spaceId" | "userId">;
type PreviewActor = OwnerRef & { signal: AbortSignal };
type PreviewOptions = {
  optedIn?: boolean;
  retentionDays?: number;
  inventoryOnly?: boolean;
  now?: Date;
};
const cacheDirectories = StorageCacheDirectorySchema.options;

/** Server-owned records for the authenticated actor's membership and selected bot. */
export type BrowserCacheScope = {
  membership: OwnerRef & { role: string };
  bot: OwnerRef & { id: string; computerId: string | null; archivedAt: Date | null };
  computer: OwnerRef & {
    id: string;
    scope: string;
    homeKey: string;
    state: string;
    updatedAt: Date;
    providerRef: string | null;
    runningSince: Date | null;
    pendingCreateKey: string | null;
    controlHolder: string;
    controlLeaseId: string | null;
    maintenanceId: string | null;
    homeBackupPendingAt: Date | null;
    homeDiskMountTokenId: string | null;
    activeExecutionLeases: number;
  };
};

export type BrowserCacheScopeDb = Pick<PrismaClient, "spaceMember" | "bot">;

async function readStorageOwner(db: BrowserCacheScopeDb, { spaceId, userId }: OwnerRef) {
  const membership = await db.spaceMember.findUnique({
    where: {
      spaceId_userId: { spaceId, userId },
      member: { user: { deactivatedAt: null } },
      space: { deletingAt: null },
    },
    select: { spaceId: true, userId: true, role: true },
  });
  return membership && isOwnerRole(membership.role) ? membership : null;
}

function ownedLocalBrowserBots({ spaceId, userId }: OwnerRef) {
  return {
    spaceId,
    userId,
    archivedAt: null,
    computerSwitching: false,
    computer: {
      is: {
        spaceId,
        userId,
        scope: "team",
        homeKey: computerHomeKey({ mode: "team", spaceId, userId }),
        homeDiskId: null,
        homeStorageId: null,
        restorePending: false,
      },
    },
  };
}

export function listOwnedBrowserStorageTargets(db: BrowserCacheScopeDb, actor: OwnerRef) {
  return runAsTenant(actor, async () => {
    if (!(await readStorageOwner(db, actor))) return null;
    const bots = await db.bot.findMany({
      where: ownedLocalBrowserBots(actor),
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true },
    });
    return { bots };
  });
}

/** Read just the owner, bot, computer and unexpired execution-lease evidence for a preview. */
async function readOwnedBrowserCacheScope(
  db: BrowserCacheScopeDb,
  actor: OwnerRef,
  botId: string,
): Promise<BrowserCacheScope | null> {
  const membership = await readStorageOwner(db, actor);
  if (!membership) return null;
  const row = await db.bot.findFirst({
    where: { ...ownedLocalBrowserBots(actor), id: botId },
    select: {
      id: true,
      spaceId: true,
      userId: true,
      archivedAt: true,
      computerId: true,
      computer: {
        select: {
          id: true,
          spaceId: true,
          userId: true,
          scope: true,
          homeKey: true,
          state: true,
          updatedAt: true,
          providerRef: true,
          runningSince: true,
          pendingCreateKey: true,
          controlHolder: true,
          controlLeaseId: true,
          maintenanceId: true,
          homeBackupPendingAt: true,
          homeDiskMountTokenId: true,
          _count: { select: { executionLeases: { where: { expiresAt: { gt: new Date() } } } } },
        },
      },
    },
  });
  if (!row?.computer) return null;
  const {
    computer: { _count, ...computer },
    ...bot
  } = row;
  return {
    membership,
    bot,
    computer: { ...computer, activeExecutionLeases: _count.executionLeases },
  };
}

export function previewBrowserCaches(
  store: LocalAgentHomeStore,
  actor: PreviewActor,
  readScope: () => Promise<BrowserCacheScope | null>,
  options: PreviewOptions = {},
) {
  return previewHomeBrowserCaches(
    async (homeKey) =>
      store.describe().id === "local-fs" && !store.isWriting(homeKey)
        ? localHomeDirectory(store, homeKey)
        : undefined,
    actor,
    readScope,
    options,
  );
}

/** Entry point for a server-authenticated actor using the runtime database client. */
export function previewOwnedBrowserCaches(
  store: LocalAgentHomeStore,
  db: BrowserCacheScopeDb,
  actor: PreviewActor,
  botId: string,
  options: Omit<PreviewOptions, "now"> = {},
) {
  return previewBrowserCaches(
    store,
    actor,
    () => runAsTenant(actor, () => readOwnedBrowserCacheScope(db, actor, botId)),
    {
      optedIn: options.optedIn,
      retentionDays: options.retentionDays,
      inventoryOnly: options.inventoryOnly,
    },
  );
}

export async function inspectOwnedBrowserStorage(
  store: LocalAgentHomeStore,
  db: BrowserCacheScopeDb,
  actor: PreviewActor,
  input: SpaceStorageInspect,
): Promise<SpaceStorageReport> {
  const { entries } = await previewOwnedBrowserCaches(store, db, actor, input.botId, {
    optedIn: input.mode === "preview",
    inventoryOnly: input.mode === "inventory",
    retentionDays: input.retentionDays,
  });
  let logical = 0n;
  let allocated = 0n;
  const reportEntries = entries.map((entry) => {
    if (entry.status === "protected") return entry;
    logical += entry.logicalBytes;
    allocated += entry.allocatedBytes;
    return {
      relativePath: entry.relativePath,
      status: entry.status,
      logicalBytes: entry.logicalBytes.toString(),
      allocatedBytes: entry.allocatedBytes.toString(),
    };
  });
  return {
    entries: reportEntries,
    logicalBytes: logical.toString(),
    allocatedBytes: allocated.toString(),
    warningReached:
      input.mode === "inventory" &&
      input.warningMiB !== undefined &&
      allocated >= BigInt(input.warningMiB) * 1024n * 1024n,
  };
}

type ProtectedReason =
  | "opt_in_required"
  | "owner_required"
  | "unsupported_scope"
  | "activity_unconfirmed"
  | "invalid_retention"
  | "missing"
  | "empty"
  | "inspection_failed"
  | CacheInventoryRefusal["reason"];

type CachePreviewEntry = { relativePath: `Default/${(typeof cacheDirectories)[number]}` } & (
  | { status: "protected"; reason: ProtectedReason }
  | {
      status: "candidate";
      reason: "regenerable_idle_cache";
      logicalBytes: bigint;
      allocatedBytes: bigint;
    }
  | { status: "measured"; reason: "inventory"; logicalBytes: bigint; allocatedBytes: bigint }
);

function protectedPreview(reason: ProtectedReason) {
  return {
    protectedProfileData: true as const,
    entries: cacheDirectories.map(
      (name): CachePreviewEntry => ({
        relativePath: `Default/${name}`,
        status: "protected",
        reason,
      }),
    ),
  };
}

function matchesOwner(a: OwnerRef, b: OwnerRef) {
  return a.spaceId === b.spaceId && a.userId === b.userId;
}

async function entryInfo(entry: string) {
  try {
    return await lstat(entry, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function inspectionReason(error: unknown, signal: AbortSignal): ProtectedReason {
  signal.throwIfAborted();
  return error instanceof CacheInventoryRefusal ? error.reason : "inspection_failed";
}

const PROFILE_ACTIVITY_MARKERS = [
  "SingletonCookie",
  "SingletonLock",
  "SingletonSocket",
  "DevToolsActivePort",
] as const;

function protectionReason(
  actor: OwnerRef,
  { membership, bot, computer }: BrowserCacheScope,
  cutoff: number,
): ProtectedReason | undefined {
  if (
    !matchesOwner(actor, membership) ||
    !isOwnerRole(membership.role) ||
    !matchesOwner(actor, bot) ||
    !matchesOwner(actor, computer)
  )
    return "owner_required";

  if (
    !bot.id ||
    bot.archivedAt !== null ||
    bot.computerId !== computer.id ||
    computer.scope !== "team" ||
    computer.homeKey !==
      computerHomeKey({ mode: "team", spaceId: actor.spaceId, userId: actor.userId })
  )
    return "unsupported_scope";
  const lastActivity = computer.updatedAt.getTime();
  if (
    !["stopped", "suspended"].includes(computer.state) ||
    computer.providerRef !== null ||
    computer.runningSince !== null ||
    computer.pendingCreateKey !== null ||
    computer.controlHolder !== "none" ||
    computer.controlLeaseId !== null ||
    computer.maintenanceId !== null ||
    computer.homeBackupPendingAt !== null ||
    computer.homeDiskMountTokenId !== null ||
    computer.activeExecutionLeases !== 0 ||
    !Number.isFinite(lastActivity) ||
    lastActivity > cutoff
  )
    return "activity_unconfirmed";
}

/** An internal preview. Read fresh ownership and activity from a trusted server-side caller. */
export async function previewHomeBrowserCaches(
  localHomePath: (homeKey: string) => Promise<string | undefined>,
  actor: PreviewActor,
  readScope: () => Promise<BrowserCacheScope | null>,
  options: PreviewOptions,
) {
  actor.signal.throwIfAborted();
  const inventoryOnly = options.inventoryOnly === true;
  if (!inventoryOnly && options.optedIn !== true) return protectedPreview("opt_in_required");
  const now = (options.now ?? new Date()).getTime();
  const days = options.retentionDays === undefined ? 14 : options.retentionDays;
  const cutoff = inventoryOnly ? now : now - days * DAY_MS;
  if (!Number.isSafeInteger(days) || days < 1 || !Number.isSafeInteger(cutoff) || cutoff < 0)
    return protectedPreview("invalid_retention");

  try {
    const scope = await readScope();
    if (!scope) return protectedPreview("owner_required");
    const protectedReason = protectionReason(actor, scope, cutoff);
    if (protectedReason) return protectedPreview(protectedReason);
    actor.signal.throwIfAborted();
    const { id: botId } = scope.bot;
    const { id: computerId, homeKey } = scope.computer;
    const updatedAt = scope.computer.updatedAt.getTime();
    const home = await localHomePath(homeKey);
    if (!home) return protectedPreview("unsupported_scope");
    const profiles = path.join(home, path.posix.basename(DEFAULT_DESKTOP_ENV.browserProfilesDir));
    const profile = path.join(profiles, path.posix.basename(browserProfilePathForScreen(botId)));
    const defaults = path.join(profile, "Default");
    const anchors = new Map<string, NonNullable<Awaited<ReturnType<typeof entryInfo>>>>();
    for (const dir of [home, profiles, profile, defaults]) {
      actor.signal.throwIfAborted();
      const info = await entryInfo(dir);
      if (!info) return protectedPreview("missing");
      if (
        !info.isDirectory() ||
        (anchors.size && info.dev !== anchors.get(home)?.dev) ||
        (await realpath(dir)) !== dir
      )
        return protectedPreview("unsafe_path");
      anchors.set(dir, info);
    }
    async function hasActivityMarker() {
      for (const name of PROFILE_ACTIVITY_MARKERS) {
        // A dangling symlink is still evidence of possible browser activity.
        if (await entryInfo(path.join(profile, name))) return true;
      }
      return false;
    }
    if (await hasActivityMarker()) return protectedPreview("activity_unconfirmed");

    const cutoffNs = inventoryOnly ? undefined : BigInt(cutoff) * 1_000_000n;
    const entries: CachePreviewEntry[] = [];
    const candidateChecks = new Map<string, () => Promise<void>>();
    for (const name of cacheDirectories) {
      actor.signal.throwIfAborted();
      const relativePath = `Default/${name}` as const;
      const directory = path.join(defaults, name);
      const info = await entryInfo(directory);
      let reason: ProtectedReason;
      if (!info) reason = "missing";
      else if (!info.isDirectory() || info.dev !== anchors.get(home)?.dev) reason = "unsafe_path";
      else {
        try {
          const { totals, revalidate } = await inventoryCacheDirectory(directory, actor.signal, {
            cutoffNs,
            expected: info,
          });
          if (totals.files) {
            candidateChecks.set(relativePath, revalidate);
            entries.push({
              relativePath,
              ...(inventoryOnly
                ? { status: "measured", reason: "inventory" }
                : { status: "candidate", reason: "regenerable_idle_cache" }),
              logicalBytes: totals.logicalBytes,
              allocatedBytes: totals.allocatedBytes,
            });
            continue;
          }
          reason = "empty";
        } catch (error) {
          reason = inspectionReason(error, actor.signal);
        }
      }
      entries.push({ relativePath, status: "protected", reason });
    }

    const currentScope = await readScope();
    if (!currentScope) return protectedPreview("owner_required");
    const currentProtection = protectionReason(actor, currentScope, cutoff);
    if (currentProtection) return protectedPreview(currentProtection);
    if (
      currentScope.bot.id !== botId ||
      currentScope.computer.id !== computerId ||
      currentScope.computer.updatedAt.getTime() !== updatedAt ||
      (await localHomePath(homeKey)) !== home
    )
      return protectedPreview("activity_unconfirmed");

    // Scope and path reads can yield while the workspace changes. Check the
    // retained metadata after those reads, with no second traversal.
    if (await hasActivityMarker()) return protectedPreview("activity_unconfirmed");
    for (const [dir, expected] of anchors) {
      const current = await entryInfo(dir);
      if (!current || !sameStorageEntry(current, expected) || (await realpath(dir)) !== dir)
        return protectedPreview("unsafe_path");
    }
    for (const [i, { relativePath }] of entries.entries()) {
      try {
        await candidateChecks.get(relativePath)?.();
      } catch (error) {
        entries[i] = {
          relativePath,
          status: "protected",
          reason: inspectionReason(error, actor.signal),
        };
      }
    }
    actor.signal.throwIfAborted();
    return { protectedProfileData: true as const, entries };
  } catch {
    actor.signal.throwIfAborted();
    return protectedPreview("inspection_failed");
  }
}
