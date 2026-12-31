import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtempDisposable,
  realpath,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { storageInventory } from "./storage-inventory.mjs";
import { inventoryFiles } from "./storage-inventory-files.mjs";

const cli = fileURLToPath(new URL("./storage-inventory.mjs", import.meta.url));

test("reports logical and allocated observations without filenames and avoids nested double counting", async () => {
  await using fixture = await mkdtempDisposable(path.join(await realpath(tmpdir()), "rk-storage-"));
  const runtime = path.join(fixture.path, "private-runtime-root");
  const backup = path.join(runtime, "private-backup-root");
  const development = path.join(fixture.path, "private-dev-root");
  await mkdir(backup, { recursive: true });
  await mkdir(development);
  const sparse = path.join(runtime, "private-runtime-file");
  await writeFile(sparse, "");
  await truncate(sparse, 2 * 1024 * 1024);
  await writeFile(path.join(backup, "private-backup-file"), "data");
  await writeFile(path.join(development, "private-dev-file"), "test fixture");
  const blocks = (await lstat(sparse, { bigint: true })).blocks;
  const output = execFileSync(
    process.execPath,
    [
      cli,
      "--runtime",
      runtime,
      "--backup",
      backup,
      "--development",
      development,
      "--backup",
      backup,
    ],
    { encoding: "utf8" },
  );
  assert.doesNotMatch(output, /private-|fixture/);
  const { files, docker } = JSON.parse(output);
  assert.equal(docker, null);
  assert.equal(files.coverage, "measured");
  assert.deepEqual(
    files.roots.map(({ root, category, selections }) => [root, category, selections]),
    [
      [1, "runtime", 1],
      [2, "backup", 2],
      [3, "development", 1],
    ],
  );
  assert.equal(files.roots[0].counts.separatelySelectedRoots, 1);
  assert.deepEqual(files.roots[0].exclusiveObserved, {
    files: 1,
    logicalBytes: String(2 * 1024 * 1024),
    allocatedBytes: String(blocks * 512n),
  });
  assert.equal(files.roots[1].exclusiveObserved.logicalBytes, "4");
  assert.equal(files.roots[2].exclusiveObserved.logicalBytes, "12");
});

test("counts internal hard links once and separates linked or conflicting ownership", async () => {
  await using fixture = await mkdtempDisposable(path.join(await realpath(tmpdir()), "rk-storage-"));
  const runtime = path.join(fixture.path, "runtime");
  const dev = path.join(fixture.path, "dev");
  const backup = path.join(fixture.path, "backup");
  await Promise.all([runtime, dev, backup].map((directory) => mkdir(directory)));
  const internal = path.join(runtime, "inside");
  const mixed = path.join(runtime, "cross-root");
  const external = path.join(runtime, "outside-root");
  await writeFile(internal, "aa");
  await writeFile(mixed, "bbb");
  await writeFile(external, "cccc");
  await link(internal, path.join(runtime, "inside-alias"));
  await link(mixed, path.join(dev, "cross-root-alias"));
  await link(external, path.join(fixture.path, "outside-selected"));
  await writeFile(path.join(backup, "conflicting-selection"), "ddddd");
  const {
    report: { files },
  } = await storageInventory([
    "--runtime",
    runtime,
    "--development",
    dev,
    "--development",
    backup,
    "--backup",
    backup,
  ]);
  assert.equal(files.roots[0].exclusiveObserved.logicalBytes, "2");
  assert.equal(files.roots[0].exclusiveObserved.files, 1);
  assert.equal(files.roots[1].exclusiveObserved.logicalBytes, "0");
  assert.equal(files.roots[2].category, "shared");
  assert.equal(files.sharedOrUnattributedObserved.logicalBytes, "12");
  assert.equal(files.sharedOrUnattributedObserved.files, 3);
});

test("skips symlinks and withholds totals for missing or linked roots", async () => {
  await using fixture = await mkdtempDisposable(path.join(await realpath(tmpdir()), "rk-storage-"));
  const root = path.join(fixture.path, "runtime");
  const unknown = path.join(fixture.path, "sensitive-target");
  const linkedParent = path.join(fixture.path, "redirect");
  const missing = path.join(fixture.path, "missing");
  await mkdir(root);
  await mkdir(unknown);
  await mkdir(path.join(unknown, "nested"));
  await writeFile(path.join(unknown, "private-file"), "fixture");
  await writeFile(path.join(root, "ordinary"), "one");
  await symlink(path.join(unknown, "private-file"), path.join(root, "link"));
  await symlink(missing, path.join(root, "broken"));
  await symlink(unknown, linkedParent, "junction");
  const {
    report: { files },
    code,
  } = await storageInventory([
    "--runtime",
    root,
    "--backup",
    missing,
    "--development",
    linkedParent,
    "--development",
    path.join(linkedParent, "nested"),
  ]);
  assert.equal(code, 2);
  assert.equal(files.roots[0].counts.symlinks, 2);
  assert.equal(files.roots[0].exclusiveObserved.logicalBytes, "3");
  assert.deepEqual(
    files.roots.map(({ status }) => status),
    ["partial", "missing", "linked_root", "linked_root"],
  );
  assert.ok(files.roots.slice(1).every(({ exclusiveObserved }) => exclusiveObserved === null));
  assert.doesNotMatch(JSON.stringify(files), /sensitive-target|private-file|redirect/);
});

test("reports healthy observations when another directory is unreadable", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, async () => {
  await using fixture = await mkdtempDisposable(path.join(await realpath(tmpdir()), "rk-storage-"));
  const root = path.join(fixture.path, "runtime");
  const locked = path.join(root, "private-unreadable");
  await mkdir(locked, { recursive: true });
  await writeFile(path.join(locked, "private-file"), "fixture");
  await writeFile(path.join(root, "ordinary"), "one");
  await chmod(locked, 0);
  try {
    const {
      report: { files },
      code,
    } = await storageInventory(["--runtime", root, "--backup", locked]);
    assert.equal(code, 2);
    assert.equal(files.roots[1].status, "inaccessible");
    assert.equal(files.roots[1].exclusiveObserved, null);
    // The ancestor accounts for its own files only because this is a separate selected root.
    assert.equal(files.roots[0].exclusiveObserved.logicalBytes, "3");
    assert.doesNotMatch(JSON.stringify(files), /private-unreadable|private-file/);
    const {
      report: { files: parentOnly },
    } = await storageInventory(["--runtime", root]);
    assert.equal(parentOnly.roots[0].status, "partial");
    assert.equal(parentOnly.roots[0].counts.unreadableEntries, 1);
    assert.equal(parentOnly.roots[0].exclusiveObserved.logicalBytes, "3");
  } finally {
    await chmod(locked, 0o700);
  }
});

test("bounds the deduplication index without indexing singly linked files", async () => {
  await using fixture = await mkdtempDisposable(path.join(await realpath(tmpdir()), "rk-storage-"));
  for (let i = 0; i < 24; i += 1) await writeFile(path.join(fixture.path, String(i)), "one");
  const original = path.join(fixture.path, "hardlinked");
  await writeFile(original, "outside the index");
  await link(original, path.join(fixture.path, "alias"));
  const files = await inventoryFiles([{ category: "runtime", directory: fixture.path }], {
    indexLimit: 1,
  });
  assert.equal(files.coverage, "partial");
  assert.equal(files.roots[0].counts.unindexedEntries, 2);
  assert.equal(files.roots[0].exclusiveObserved.files, 24);
  assert.equal(files.roots[0].exclusiveObserved.logicalBytes, "72");
});

test("lists labelled Docker volumes even when unattached and counts only observed project data", async () => {
  const id = "a".repeat(64);
  const image = `sha256:${"b".repeat(64)}`;
  const project = "private-project";
  const socket = "/private/fixture/docker.sock";
  const label = `label=com.docker.compose.project=${project}`;
  const requests = [];
  const { code, report } = await storageInventory(
    ["--docker-socket", socket, "--docker-project", project],
    {
      connectDocker: (selected) => {
        assert.equal(selected, socket);
        return (args) => {
          requests.push(args);
          if (args[0] === "container" && args[1] === "ls") return `${id}\n`;
          if (args[0] === "container" && args[1] === "inspect")
            return `9007199254740993\t"${image}"\t"private-attached"\n`;
          if (args[0] === "image") return `${image}\n`;
          if (args[0] === "volume") return "private-attached\nprivate-detached\n";
          throw new Error("unexpected command");
        };
      },
    },
  );
  assert.deepEqual(requests.slice(0, 3), [
    ["container", "ls", "--all", "--no-trunc", "--quiet", "--filter", label],
    ["image", "ls", "--all", "--no-trunc", "--quiet", "--filter", label],
    ["volume", "ls", "--quiet", "--filter", label],
  ]);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].slice(0, 4), ["container", "inspect", "--size", "--format"]);
  assert.equal(requests[3].at(-1), id);
  assert.equal(code, 0);
  assert.equal(report.files, null);
  assert.equal(report.docker.projects[0].observedVolumesUsedByContainers, 1);
  assert.equal(report.docker.projects[0].volumesWithProjectLabel, 2);
  assert.equal(report.docker.projects[0].observedWritableLayerBytes, "9007199254740993");
  assert.equal(report.docker.projects[0].volumeBytes, null);
  assert.doesNotMatch(JSON.stringify(report), /private|fixture|sha256/);
});

test("keeps healthy Docker measurements when a container disappears or a listing fails", async () => {
  const id = "a".repeat(64);
  const deleted = "c".repeat(64);
  const image = `sha256:${"b".repeat(64)}`;
  const { report, code } = await storageInventory(
    ["--docker-socket", "/fixture/docker.sock", "--docker-project", "fixture"],
    {
      connectDocker: () => (args) => {
        if (args[0] === "container" && args[1] === "ls") return `${id}\n${deleted}\n`;
        if (args[0] === "image") return "";
        if (args[0] === "container" && args.at(-1) === id) return `512\t"${image}"\n`;
        throw new Error("private stderr from Docker");
      },
    },
  );
  assert.equal(code, 2);
  assert.equal(report.docker.coverage, "partial");
  assert.equal(report.docker.projects[0].containers, 2);
  assert.equal(report.docker.projects[0].measuredWritableLayers, 1);
  assert.equal(report.docker.projects[0].observedWritableLayerBytes, "512");
  assert.equal(report.docker.projects[0].volumesWithProjectLabel, null);
  assert.doesNotMatch(JSON.stringify(report), /stderr|private/);
});

test("validates Docker opt-in and redacts invalid CLI arguments even in stderr", async () => {
  let calls = 0;
  const connectDocker = () => {
    calls += 1;
    throw new Error("private Docker failure");
  };
  for (const args of [
    ["--docker-socket", "/private/sock"],
    ["--docker-project", "project"],
    ["--docker-socket", "tcp://private:2375", "--docker-project", "project"],
    ["--docker-socket", "/fixture", "--docker-project", "project;private"],
  ]) {
    const result = await storageInventory(args, { connectDocker });
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.error, /private/);
  }
  assert.equal(calls, 0);
  assert.throws(
    () =>
      execFileSync(process.execPath, [cli, "--private=/some/private/path"], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    (error) => error.status === 1 && !error.stderr.toString().includes("private"),
  );
  const unavailable = await storageInventory(
    ["--docker-socket", "/fixture", "--docker-project", "project"],
    { connectDocker },
  );
  assert.equal(unavailable.code, 2);
  assert.equal(unavailable.report.docker.coverage, "unavailable");
  assert.doesNotMatch(JSON.stringify(unavailable), /private/);
});
