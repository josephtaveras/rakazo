import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { browserProfilePathForScreen } from "@rakazo/core/node/desktop-runtime";
import type { Prisma } from "@rakazo/db";
import { computerHomeKey } from "@rakazo/db";
import { expect, onTestFinished, it as test, vi } from "vitest";
import { LocalAgentHomeStore } from "./home.js";
import type { BrowserCacheScope, BrowserCacheScopeDb } from "./home-browser-cache.js";
import {
  previewBrowserCaches,
  previewHomeBrowserCaches,
  previewOwnedBrowserCaches,
} from "./home-browser-cache.js";

const now = new Date("2026-12-31T00:00:00Z");
const cutoff = new Date("2026-12-17T00:00:00Z");
const recent = new Date(cutoff.getTime() + 1000);
const owner = { spaceId: "space", userId: "owner" };
const it = test.skipIf(process.platform !== "darwin" && process.platform !== "linux");

async function fixture(initializeLock = true) {
  const root = await mkdtemp(path.join(tmpdir(), "rakazo-browser-cache-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const store = new LocalAgentHomeStore(root);
  const homeKey = computerHomeKey({ mode: "team", ...owner });
  const scope = {
    membership: { ...owner, id: "membership", role: "owner" },
    bot: { ...owner, id: "bot", archivedAt: null, computerId: "computer", updatedAt: cutoff },
    computer: {
      ...owner,
      id: "computer",
      scope: "team",
      homeKey,
      kind: "local-vm",
      homeRevision: "saved",
      screenGeneration: 1,
      state: "suspended",
      updatedAt: cutoff,
      runningSince: null,
      providerRef: null,
      pendingCreateKey: null,
      controlHolder: "none",
      controlLeaseId: null,
      maintenanceId: null,
      homeBackupPendingAt: null,
      homeDiskMountTokenId: null,
      activeExecutionLeases: 0,
    },
  } satisfies BrowserCacheScope;
  const home = store.pathFor(homeKey);
  const profile = path.join(
    home,
    ".browser-profiles",
    path.basename(browserProfilePathForScreen("bot")),
  );
  const defaults = path.join(profile, "Default");
  const cache = path.join(defaults, "Cache");
  if (initializeLock) await store.withRevisionWrite(homeKey, async () => {});
  await mkdir(cache, { recursive: true });
  const actor = { ...owner, signal: new AbortController().signal };
  function preview(
    options: { optedIn?: boolean; retentionDays?: number } = { optedIn: true },
    readScope: () => Promise<BrowserCacheScope | null> = async () => scope,
  ) {
    return previewBrowserCaches(store, actor, readScope, { ...options, now });
  }
  return { root, home, profile, defaults, cache, actor, scope, preview, store };
}

test("keeps an uncoordinated legacy home protected without creating lock metadata", async () => {
  const { root, cache, preview } = await fixture(false);
  await writeFile(path.join(cache, "fixture"), "legacy data");
  expect((await preview()).entries.map(({ reason }) => reason)).toEqual(
    Array(3).fill("unsupported_scope"),
  );
  await expect(lstat(path.join(root, "home-locks"))).rejects.toMatchObject({ code: "ENOENT" });
});

test.skipIf(process.platform === "darwin" || process.platform === "linux")(
  "preserves store writes when kernel review locks are unsupported",
  async () => {
    const { root, scope, store, preview } = await fixture(false);
    await expect(store.revise(scope.computer.homeKey)).resolves.toEqual(expect.any(String));
    expect((await preview()).entries[0]?.reason).toBe("unsupported_scope");
    await expect(lstat(path.join(root, "home-locks"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("previews exactly the known cache at the retention boundary and counts internal hard links once", async () => {
  const { cache, defaults, preview } = await fixture();
  const file = path.join(cache, "fixture-payload");
  await writeFile(file, "data");
  await link(file, path.join(cache, "another-name"));
  await utimes(file, cutoff, cutoff);
  await utimes(cache, cutoff, cutoff);
  await writeFile(path.join(defaults, "Cookies"), "protected fixture");
  await mkdir(path.join(defaults, "CacheStorage"));
  const before = await lstat(file, { bigint: true });

  expect(await preview()).toEqual({
    protectedProfileData: true,
    entries: [
      {
        relativePath: "Default/Cache",
        status: "candidate",
        reason: "regenerable_idle_cache",
        logicalBytes: 4n,
        allocatedBytes: before.blocks * 512n,
      },
      { relativePath: "Default/Code Cache", status: "protected", reason: "missing" },
      { relativePath: "Default/GPUCache", status: "protected", reason: "missing" },
    ],
  });
  expect((await lstat(file, { bigint: true })).nlink).toBe(2n);
});

it("defaults to protection before requesting the owner or computer records", async () => {
  const { preview } = await fixture();
  const result = await preview({}, async () => {
    throw new Error("preview must not load scope before opt-in");
  });
  expect(result.entries.map((item) => item.reason)).toEqual(Array(3).fill("opt_in_required"));
});

it("reports all three caches absent in a saved local checkpoint that excluded them", async () => {
  const { root, actor, scope } = await fixture();
  const store = new LocalAgentHomeStore(path.join(root, "saved"));
  const profile = path.join(
    ".browser-profiles",
    path.basename(browserProfilePathForScreen(scope.bot.id)),
    "Default",
  );
  const source = path.join(root, "workspace");
  const cacheNames = ["Cache", "Code Cache", "GPUCache"] as const;
  for (const name of cacheNames) {
    const cache = path.join(source, profile, name);
    await mkdir(cache, { recursive: true });
    await writeFile(path.join(cache, "fixture-cache"), "regenerable fixture");
  }
  await writeFile(path.join(source, profile, "Cookies"), "synthetic session");
  await store.commit(scope.computer.homeKey, source, {
    ...actor,
    operationId: "fixture",
    traceId: "fixture",
  });
  const saved = path.join(store.pathFor(scope.computer.homeKey), profile);
  expect((await lstat(path.join(saved, "Cookies"))).isFile()).toBe(true);
  const report = await previewBrowserCaches(store, actor, async () => scope, {
    inventoryOnly: true,
    now,
  });
  expect(report.entries).toEqual(
    cacheNames.map((name) => ({
      relativePath: `Default/${name}`,
      status: "protected",
      reason: "missing",
    })),
  );
});

it("protects saved cache inventory before resolving a path for an attached provider", async () => {
  const { actor, scope } = await fixture();
  const pathFor = vi.fn(async () => undefined);
  const report = await previewHomeBrowserCaches(
    pathFor,
    actor,
    async () => ({ ...scope, computer: { ...scope.computer, providerRef: "fixture" } }),
    { inventoryOnly: true, now },
  );
  expect(pathFor).not.toHaveBeenCalled();
  expect(report.entries.map((entry) => entry.reason)).toEqual(
    Array(3).fill("activity_unconfirmed"),
  );
});

it.each([
  ["member", { membership: { role: "member" } }, "owner_required"],
  ["other space", { bot: { spaceId: "other" } }, "owner_required"],
  ["other user", { computer: { userId: "other" } }, "owner_required"],
  ["unlinked bot", { bot: { computerId: "other" } }, "unsupported_scope"],
  ["legacy home", { computer: { homeKey: "team-space" } }, "unsupported_scope"],
  ["running", { computer: { state: "running" } }, "activity_unconfirmed"],
  ["allocated provider", { computer: { providerRef: "fixture" } }, "activity_unconfirmed"],
  ["active lease", { computer: { activeExecutionLeases: 1 } }, "activity_unconfirmed"],
  ["recently stopped", { computer: { updatedAt: recent } }, "activity_unconfirmed"],
  ["unknown activity age", { computer: { updatedAt: new Date(NaN) } }, "activity_unconfirmed"],
] as const)("protects a %s scope", async (_name, overrides, reason) => {
  const { scope, preview } = await fixture();
  const result = await preview({ optedIn: true }, async () => ({
    membership: { ...scope.membership, ...("membership" in overrides && overrides.membership) },
    bot: { ...scope.bot, ...("bot" in overrides && overrides.bot) },
    computer: { ...scope.computer, ...("computer" in overrides && overrides.computer) },
  }));
  expect(result.entries.map((item) => item.reason)).toEqual(Array(3).fill(reason));
});

it.each([0, -1, 0.5, NaN, Infinity])(
  "protects invalid retention of %s days",
  async (retentionDays) => {
    const { preview } = await fixture();
    const result = await preview({ optedIn: true, retentionDays });
    expect(result.entries.map((item) => item.reason)).toEqual(Array(3).fill("invalid_retention"));
  },
);

it("uses the owner's retention override", async () => {
  const { scope, cache, preview } = await fixture();
  const file = path.join(cache, "fixture");
  await writeFile(file, "data");
  await utimes(file, recent, recent);
  await utimes(cache, recent, recent);
  scope.computer.updatedAt = recent;
  expect((await preview()).entries[0]?.reason).toBe("activity_unconfirmed");
  expect((await preview({ optedIn: true, retentionDays: 13 })).entries[0]?.status).toBe(
    "candidate",
  );
});

it("protects an old directory if a file was read or written inside the retention period", async () => {
  const { cache, preview } = await fixture();
  const file = path.join(cache, "fixture");
  await writeFile(file, "data");
  await utimes(cache, cutoff, cutoff);
  for (const [atime, mtime] of [
    [recent, cutoff],
    [cutoff, recent],
  ] as const) {
    await utimes(file, atime, mtime);
    expect((await preview()).entries[0]?.reason).toBe("recent");
  }
});

it("protects external hard links, including links between otherwise eligible cache trees", async () => {
  const { cache, defaults, preview } = await fixture();
  const file = path.join(cache, "fixture");
  const gpu = path.join(defaults, "GPUCache");
  await mkdir(gpu);
  await writeFile(file, "data");
  await link(file, path.join(gpu, "duplicate"));
  await link(file, path.join(defaults, "outside-cache"));
  await Promise.all([file, cache, gpu].map((entry) => utimes(entry, cutoff, cutoff)));

  expect((await preview()).entries.map((item) => item.reason)).toEqual([
    "external_links",
    "missing",
    "external_links",
  ]);
});

it("protects linked cache roots and linked entries without surfacing names", async () => {
  const { root, cache, defaults, preview } = await fixture();
  await symlink(path.join(root, "unknown"), path.join(cache, "fixture-link"));
  await symlink(cache, path.join(defaults, "GPUCache"), "junction");
  await utimes(cache, cutoff, cutoff);
  expect((await preview()).entries).toEqual([
    { relativePath: "Default/Cache", status: "protected", reason: "unsafe_path" },
    { relativePath: "Default/Code Cache", status: "protected", reason: "missing" },
    { relativePath: "Default/GPUCache", status: "protected", reason: "unsafe_path" },
  ]);
});

it("protects a profile with a dangling Chromium lock", async () => {
  const { root, profile, preview } = await fixture();
  await symlink(path.join(root, "missing"), path.join(profile, "SingletonLock"));
  expect((await preview()).entries.map((item) => item.reason)).toEqual(
    Array(3).fill("activity_unconfirmed"),
  );
});

it("protects a linked profile before inspecting any cache directory", async () => {
  const { root, profile, preview } = await fixture();
  const moved = path.join(root, "other-profile");
  await rename(profile, moved);
  await symlink(moved, profile, "junction");
  expect((await preview()).entries.map((item) => item.reason)).toEqual(
    Array(3).fill("unsafe_path"),
  );
});

it("discards candidates when the second activity read observes a restart", async () => {
  const { cache, scope, preview } = await fixture();
  const file = path.join(cache, "fixture");
  await writeFile(file, "data");
  await Promise.all([file, cache].map((entry) => utimes(entry, cutoff, cutoff)));
  let reads = 0;
  const result = await preview({ optedIn: true }, async () => {
    reads += 1;
    return reads === 1 ? scope : { ...scope, computer: { ...scope.computer, state: "running" } };
  });
  expect(reads).toBe(2);
  expect(result.entries.map((entry) => entry.reason)).toEqual(
    Array(3).fill("activity_unconfirmed"),
  );
});

it.each([
  ["new Chromium lock", "activity_unconfirmed"],
  ["changed candidate file", "unsafe_path"],
  ["moved profile directory", "unsafe_path"],
  ["interrupted home replacement", "activity_unconfirmed"],
  ["new home revision marker", "activity_unconfirmed"],
  ["replaced lock anchor", "activity_unconfirmed"],
] as const)(
  "protects old candidates after the last scope read observes a %s",
  async (change, reason) => {
    const { root, home, cache, defaults, profile, scope, store, preview } = await fixture();
    const file = path.join(cache, "fixture");
    await writeFile(file, "old data");
    await Promise.all([file, cache].map((entry) => utimes(entry, cutoff, cutoff)));
    expect((await preview()).entries[0]?.status).toBe("candidate");

    let reads = 0;
    const result = await preview({ optedIn: true }, async () => {
      if (++reads === 2) {
        if (change === "new Chromium lock") {
          await writeFile(path.join(profile, "SingletonLock"), "fixture");
        } else if (change === "changed candidate file") {
          await writeFile(file, "replacement data");
          await utimes(file, cutoff, cutoff);
        } else if (change === "moved profile directory") {
          await rename(defaults, path.join(profile, "moved"));
          await mkdir(defaults);
        } else if (change === "interrupted home replacement") {
          await mkdir(`${home}.previous`);
        } else if (change === "replaced lock anchor") {
          const anchor = path.join(root, "home-locks", scope.computer.homeKey);
          await rename(anchor, path.join(root, "old-anchor"));
          await store.withRevisionWrite(scope.computer.homeKey, async () => {});
        } else {
          await new LocalAgentHomeStore(root).revise(scope.computer.homeKey);
        }
      }
      return scope;
    });

    expect(reads).toBe(2);
    expect(result.entries[0]).toEqual({
      relativePath: "Default/Cache",
      status: "protected",
      reason,
    });
  },
);

it("does not recover an interrupted save while reviewing a local home", async () => {
  const { home, preview } = await fixture();
  const previous = `${home}.previous`;
  await rename(home, previous);
  const result = await preview();
  expect(result.entries[0]?.reason).toBe("activity_unconfirmed");
  await expect(lstat(home)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await lstat(previous)).isDirectory()).toBe(true);
});

it.each([
  ["home revision", { computer: { homeRevision: "new" } }],
  ["screen generation", { computer: { screenGeneration: 2 } }],
  ["bot reassignment stamp", { bot: { updatedAt: recent } }],
  ["membership replacement", { membership: { id: "replacement" } }],
] as const)("discards all measurements when the %s changes", async (_change, updates) => {
  const { cache, scope, preview } = await fixture();
  const file = path.join(cache, "fixture");
  await writeFile(file, "old data");
  await Promise.all([file, cache].map((entry) => utimes(entry, cutoff, cutoff)));
  const updated = {
    membership: { ...scope.membership, ...("membership" in updates && updates.membership) },
    bot: { ...scope.bot, ...("bot" in updates && updates.bot) },
    computer: { ...scope.computer, ...("computer" in updates && updates.computer) },
  };
  let reads = 0;
  const result = await preview({ optedIn: true }, async () => (++reads === 1 ? scope : updated));
  expect(result.entries.map(({ reason }) => reason)).toEqual(Array(3).fill("activity_unconfirmed"));
});

it("does not return measured evidence after ownership is revoked or the review is aborted", async () => {
  const { actor, store, scope, cache } = await fixture();
  const file = path.join(cache, "fixture");
  await writeFile(file, "old data");
  await Promise.all([file, cache].map((entry) => utimes(entry, cutoff, cutoff)));
  let reads = 0;
  const revoked = await previewBrowserCaches(
    store,
    actor,
    async () => (++reads === 1 ? scope : null),
    { now, inventoryOnly: true },
  );
  expect(revoked.entries.map(({ reason }) => reason)).toEqual(Array(3).fill("owner_required"));

  const controller = new AbortController();
  const cancelled = new Error("fixture cancelled");
  reads = 0;
  await expect(
    previewBrowserCaches(
      store,
      { ...actor, signal: controller.signal },
      async () => {
        if (++reads === 2) controller.abort(cancelled);
        return scope;
      },
      { now, inventoryOnly: true },
    ),
  ).rejects.toBe(cancelled);
});

it("previews an owned bot through the server reader and protects an unexpired execution lease", async () => {
  const { cache, actor, scope, store } = await fixture();
  const file = path.join(cache, "fixture");
  const old = new Date("2000-01-01T00:00:00Z");
  await writeFile(file, "data");
  await Promise.all([file, cache].map((entry) => utimes(entry, old, old)));
  scope.computer.updatedAt = old;
  const { activeExecutionLeases: _, ...computer } = scope.computer;
  let leaseCount = 0;
  const findUnique = vi.fn(async (_args: Prisma.SpaceMemberFindUniqueArgs) => scope.membership);
  const findFirst = vi.fn(async (_args: Prisma.BotFindFirstArgs) => ({
    ...scope.bot,
    computer: { ...computer, _count: { executionLeases: leaseCount } },
  }));
  const db = { spaceMember: { findUnique }, bot: { findFirst } } as unknown as BrowserCacheScopeDb;
  const preview = () => previewOwnedBrowserCaches(store, db, actor, "bot", { optedIn: true });

  expect((await preview()).entries[0]).toMatchObject({ status: "candidate", logicalBytes: 4n });
  expect(findUnique).toHaveBeenCalledTimes(2);
  expect(findFirst).toHaveBeenCalledTimes(2);
  expect(findUnique.mock.calls[0]?.[0].where).toEqual({
    spaceId_userId: owner,
    member: { user: { deactivatedAt: null } },
    space: { deletingAt: null },
  });
  expect(findFirst.mock.calls[0]?.[0]).toMatchObject({
    where: {
      ...owner,
      id: "bot",
      archivedAt: null,
      computerSwitching: false,
      computer: {
        is: {
          ...owner,
          scope: "team",
          homeDiskId: null,
          homeStorageId: null,
          restorePending: false,
        },
      },
    },
    select: {
      computer: {
        select: {
          _count: {
            select: { executionLeases: { where: { expiresAt: { gt: expect.any(Date) } } } },
          },
        },
      },
    },
  });
  leaseCount = 1;
  expect((await preview()).entries[0]?.reason).toBe("activity_unconfirmed");
});

it("checks candidate evidence after the last home-path read", async () => {
  const { actor, home, cache, scope, preview } = await fixture();
  const file = path.join(cache, "fixture");
  await writeFile(file, "old data");
  await Promise.all([file, cache].map((entry) => utimes(entry, cutoff, cutoff)));
  expect((await preview()).entries[0]?.status).toBe("candidate");

  let pathReads = 0;
  const result = await previewHomeBrowserCaches(
    async () => {
      if (++pathReads === 2) await writeFile(file, "replacement data");
      return realpath(home);
    },
    actor,
    async () => scope,
    { optedIn: true, now },
  );
  expect(pathReads).toBe(2);
  expect(result.entries[0]?.reason).toBe("unsafe_path");
});

it("requires active owner membership before the server reader loads bot evidence", async () => {
  const { actor, scope, store } = await fixture();
  const findFirst = vi.fn();
  for (const membership of [null, { ...scope.membership, role: "member" }]) {
    const db = {
      spaceMember: { findUnique: async () => membership },
      bot: { findFirst },
    } as unknown as BrowserCacheScopeDb;
    const result = await previewOwnedBrowserCaches(store, db, actor, "bot", { optedIn: true });
    expect(result.entries.map((entry) => entry.reason)).toEqual(Array(3).fill("owner_required"));
  }
  expect(findFirst).not.toHaveBeenCalled();
});
