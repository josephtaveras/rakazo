import type { BigIntStats } from "node:fs";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileHandlePath } from "./file-handle-path.js";
import type { LocalAgentHomeStore } from "./home.js";

/** Canonicalize the configured root while retaining the expected home path beneath it. */
export async function localHomeDirectory(store: LocalAgentHomeStore, homeKey: string) {
  const directory = store.pathFor(homeKey);
  const root = path.dirname(path.dirname(directory));
  return path.join(await realpath(root), path.relative(root, directory));
}

/** Measure a local home selected by an already authorized caller. */
export async function inventoryLocalHome(
  store: LocalAgentHomeStore,
  homeKey: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await store.waitForBotWrite(homeKey);
  const home = await localHomeDirectory(store, homeKey);
  return (await scanHomeDirectory(home, signal)).totals;
}

export function sameStorageEntry(a: BigIntStats, b: BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs &&
    a.nlink === b.nlink &&
    a.size === b.size &&
    a.blocks === b.blocks
  );
}

export class CacheInventoryRefusal extends Error {
  constructor(readonly reason: "recent" | "unsafe_path" | "external_links") {
    super(reason);
  }
}

export function inventoryCacheDirectory(
  home: string,
  signal: AbortSignal,
  cache: { cutoffNs?: bigint; expected: BigIntStats },
) {
  return scanHomeDirectory(home, signal, cache);
}

async function scanHomeDirectory(
  home: string,
  signal: AbortSignal,
  cache?: { cutoffNs?: bigint; expected: BigIntStats },
) {
  signal.throwIfAborted();
  if ((await realpath(home)) !== home) throw new Error("Home inventory requires an unlinked home");
  const root = await lstat(home, { bigint: true });
  if (!root.isDirectory()) throw new Error("Home inventory requires a directory");
  if (cache && !sameStorageEntry(root, cache.expected))
    throw new CacheInventoryRefusal("unsafe_path");

  const seen = new Set([root.ino]);
  const totals = { files: 0, logicalBytes: 0n, allocatedBytes: 0n, skippedEntries: 0 };
  const observed = new Map<string, BigIntStats>();
  const links = new Map<bigint, bigint>();

  function inspectCacheEntry(entry: string, info: BigIntStats) {
    if (!cache) return;
    if (observed.size >= 20_000) throw new Error("Cache inspection limit reached");
    if (
      cache.cutoffNs !== undefined &&
      (info.mtimeNs > cache.cutoffNs || (info.isFile() && info.atimeNs > cache.cutoffNs))
    )
      throw new CacheInventoryRefusal("recent");
    observed.set(entry, info);
    if (info.isFile()) links.set(info.ino, (links.get(info.ino) ?? 0n) + 1n);
  }

  async function visit(directory: string, expected: BigIntStats) {
    signal.throwIfAborted();
    const handle = await open(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      async function checkDirectory() {
        const current = await handle.stat({ bigint: true });
        if (
          !sameStorageEntry(current, expected) ||
          (await fileHandlePath(handle.fd)) !== directory
        ) {
          throw new Error("Home directory changed during inventory");
        }
      }

      await checkDirectory();
      for (const name of await readdir(directory)) {
        signal.throwIfAborted();
        const entry = path.join(directory, name);
        const info = await lstat(entry, { bigint: true });
        if (info.dev !== root.dev || (!info.isFile() && !info.isDirectory())) {
          if (cache) throw new CacheInventoryRefusal("unsafe_path");
          totals.skippedEntries += 1;
          continue;
        }
        inspectCacheEntry(entry, info);
        if (seen.has(info.ino)) {
          if (cache && info.isDirectory()) throw new CacheInventoryRefusal("unsafe_path");
          continue;
        }
        seen.add(info.ino);
        if (info.isDirectory()) {
          await visit(entry, info);
        } else {
          totals.files += 1;
          totals.logicalBytes += info.size;
          totals.allocatedBytes += info.blocks * 512n;
        }
      }
      await checkDirectory();
    } finally {
      await handle.close();
    }
  }

  inspectCacheEntry(home, root);
  await visit(home, root);
  for (const before of observed.values()) {
    signal.throwIfAborted();
    if (before.isFile() && links.get(before.ino) !== before.nlink)
      throw new CacheInventoryRefusal("external_links");
  }
  signal.throwIfAborted();

  async function revalidate() {
    for (const [entry, before] of observed) {
      signal.throwIfAborted();
      const after = await lstat(entry, { bigint: true });
      if (!sameStorageEntry(before, after) || (before.isFile() && before.atimeNs !== after.atimeNs))
        throw new CacheInventoryRefusal("unsafe_path");
    }
  }

  return { totals, revalidate };
}
