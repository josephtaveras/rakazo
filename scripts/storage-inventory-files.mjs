import { lstat, opendir, realpath } from "node:fs/promises";
import path from "node:path";

function inode(stat) {
  return `${stat.dev}:${stat.ino}`;
}

const MAX_INDEX_ENTRIES = 250_000;

function freshCounters() {
  return {
    symlinks: 0,
    specialEntries: 0,
    otherDevices: 0,
    directoryAliases: 0,
    separatelySelectedRoots: 0,
    missingEntries: 0,
    unreadableEntries: 0,
    changedFiles: 0,
    unindexedEntries: 0,
  };
}

function emptyBytes() {
  return { files: 0, logicalBytes: 0n, allocatedBytes: 0n };
}

function addFile(bytes, info) {
  bytes.files += 1;
  bytes.logicalBytes += info.size;
  if (bytes.allocatedBytes !== null) {
    bytes.allocatedBytes =
      typeof info.blocks === "bigint" && info.blocks >= 0n
        ? bytes.allocatedBytes + info.blocks * 512n
        : null;
  }
}

function packBytes(bytes) {
  return {
    files: bytes.files,
    logicalBytes: bytes.logicalBytes.toString(),
    allocatedBytes: bytes.allocatedBytes?.toString() ?? null,
  };
}

function addBytes(target, amount) {
  target.files += amount.files;
  target.logicalBytes += amount.logicalBytes;
  target.allocatedBytes =
    target.allocatedBytes === null || amount.allocatedBytes === null
      ? null
      : target.allocatedBytes + amount.allocatedBytes;
}

function sameEntry(before, after) {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.nlink === after.nlink &&
    before.size === after.size &&
    before.blocks === after.blocks &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}

class ChangedDirectory extends Error {}

async function directoryUnchanged(directory, expected) {
  try {
    const current = await lstat(directory, { bigint: true });
    return (
      current.isDirectory() &&
      sameEntry(expected, current) &&
      (await realpath(directory)) === directory
    );
  } catch {
    return false;
  }
}

function linkInfo({ nlink, size, blocks, mtimeNs, ctimeNs }) {
  return { nlink, size, blocks, mtimeNs, ctimeNs };
}

function sameLink(a, b) {
  return (
    a.nlink === b.nlink &&
    a.size === b.size &&
    a.blocks === b.blocks &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

async function scanRoot(root, selectedRoots, expected, directoryOwners, reserveIndexEntry) {
  const counters = freshCounters();
  const singleFiles = emptyBytes();
  const hardLinks = new Map();
  const dirs = new Set();
  const aliases = new Set();

  function recordFile(info) {
    if (info.nlink === 1n) {
      addFile(singleFiles, info);
      return;
    }
    const key = inode(info);
    const previous = hardLinks.get(key);
    if (previous) {
      previous.names += 1n;
      previous.changed ||= !sameLink(previous.info, info);
    } else if (reserveIndexEntry()) {
      hardLinks.set(key, { info: linkInfo(info), names: 1n, changed: false });
    } else {
      counters.unindexedEntries += 1;
    }
  }

  async function visit(directory, before) {
    if (!(await directoryUnchanged(directory, before))) throw new ChangedDirectory();
    const key = inode(before);
    const previouslyMeasured = directoryOwners.get(key);
    if (dirs.has(key) || previouslyMeasured) {
      if (previouslyMeasured) aliases.add(previouslyMeasured);
      counters.directoryAliases += 1;
      return;
    }
    if (!reserveIndexEntry()) {
      counters.unindexedEntries += 1;
      return;
    }
    let entries;
    try {
      entries = await opendir(directory);
    } catch (error) {
      if (directory === root) throw error;
      counters.unreadableEntries += 1;
      return;
    }
    dirs.add(key);
    for await (const entry of entries) {
      const child = path.join(directory, entry.name);
      if (selectedRoots.has(child)) {
        counters.separatelySelectedRoots += 1;
        continue;
      }
      let info;
      try {
        info = await lstat(child, { bigint: true });
      } catch (error) {
        if (error?.code === "ENOENT") counters.missingEntries += 1;
        else counters.unreadableEntries += 1;
        continue;
      }
      if (info.isSymbolicLink()) counters.symlinks += 1;
      else if (info.dev !== expected.dev) counters.otherDevices += 1;
      else if (info.isFile()) recordFile(info);
      else if (!info.isDirectory()) counters.specialEntries += 1;
      else await visit(child, info);
    }
    if (!(await directoryUnchanged(directory, before))) throw new ChangedDirectory();
  }

  await visit(root, expected);
  return { counters, singleFiles, hardLinks, dirs, aliases };
}

async function inspectRoot(directory) {
  try {
    // A lexical root stays the operator's boundary. In particular, never resolve
    // a linked ancestor and silently measure the redirected tree.
    if ((await realpath(directory)) !== directory) return { status: "linked_root" };
    const info = await lstat(directory, { bigint: true });
    return info.isDirectory() ? { status: "ready", info } : { status: "not_directory" };
  } catch (error) {
    if (error?.code === "ENOENT") {
      // Report a dangling final symlink as linked, not missing.
      const info = await lstat(directory).catch(() => undefined);
      return { status: info?.isSymbolicLink() ? "linked_root" : "missing" };
    }
    return { status: "inaccessible" };
  }
}

/** Group identical roots before walking. Conflicting categories stay unattributed. */
function groupRoots(requested) {
  const roots = new Map();
  for (const { category, directory } of requested) {
    const previous = roots.get(directory);
    if (previous) {
      previous.selections += 1;
      if (previous.category !== category) previous.category = "shared";
    } else {
      roots.set(directory, { root: roots.size + 1, category, selections: 1 });
    }
  }
  return roots;
}

function mergeHardLinks(inodes, local, result) {
  for (const [key, file] of local) {
    const existing = inodes.get(key);
    if (!existing) {
      inodes.set(key, { ...file, roots: [result] });
    } else {
      existing.names += file.names;
      existing.changed ||= file.changed || !sameLink(existing.info, file.info);
      existing.roots.push(result);
    }
  }
}

/** Report regular-file observations, with no filesystem paths or filenames in the result. */
export async function inventoryFiles(requested, { indexLimit = MAX_INDEX_ENTRIES } = {}) {
  const roots = groupRoots(requested);
  const results = [];
  const directoryOwners = new Map();
  const hardLinks = new Map();
  let remaining = indexLimit;
  function reserveIndexEntry() {
    if (remaining <= 0) return false;
    remaining -= 1;
    return true;
  }
  for (const [directory, selection] of roots) {
    let result = { ...selection, counts: null, exclusive: null };
    const inspected = await inspectRoot(directory);
    if (inspected.status === "ready") {
      try {
        const observed = await scanRoot(
          directory,
          roots,
          inspected.info,
          directoryOwners,
          reserveIndexEntry,
        );
        result = {
          ...result,
          status: "measured",
          counts: observed.counters,
          exclusive: observed.singleFiles,
          aliased: false,
        };
        for (const key of observed.dirs) directoryOwners.set(key, result);
        for (const previous of observed.aliases) {
          previous.counts.directoryAliases += 1;
          previous.aliased = true;
        }
        mergeHardLinks(hardLinks, observed.hardLinks, result);
      } catch (error) {
        result.status = error instanceof ChangedDirectory ? "changed" : "inaccessible";
      }
    } else result.status = inspected.status;
    results.push(result);
  }

  const shared = emptyBytes();
  for (const result of results) {
    if (result.exclusive && (result.category === "shared" || result.aliased)) {
      addBytes(shared, result.exclusive);
      result.exclusive = emptyBytes();
    }
  }
  for (const observation of hardLinks.values()) {
    const { info, names, roots: matches } = observation;
    if (observation.changed) {
      for (const match of matches) match.counts.changedFiles += 1;
      continue;
    }
    const [root] = matches;
    if (matches.length > 1 || names !== info.nlink || root.category === "shared" || root.aliased)
      addFile(shared, info);
    else addFile(root.exclusive, info);
  }

  const measured = results.map(({ aliased, counts, exclusive, ...result }) => {
    const incomplete =
      counts &&
      (counts.symlinks ||
        counts.specialEntries ||
        counts.otherDevices ||
        counts.directoryAliases ||
        counts.missingEntries ||
        counts.unreadableEntries ||
        counts.changedFiles ||
        counts.unindexedEntries ||
        exclusive.allocatedBytes === null);
    return {
      ...result,
      status: incomplete ? "partial" : result.status,
      counts,
      exclusiveObserved: exclusive && packBytes(exclusive),
    };
  });
  return {
    coverage:
      measured.every(({ status }) => status === "measured") && shared.allocatedBytes !== null
        ? "measured"
        : "partial",
    roots: measured,
    sharedOrUnattributedObserved: measured.some(({ exclusiveObserved }) => exclusiveObserved)
      ? packBytes(shared)
      : null,
  };
}
