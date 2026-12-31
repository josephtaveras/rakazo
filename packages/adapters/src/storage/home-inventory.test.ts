import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { LocalAgentHomeStore } from "./home.js";
import { inventoryLocalHome } from "./home-inventory.js";

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "rakazo-home-inventory-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const store = new LocalAgentHomeStore(path.join(root, "store"));
  const home = store.pathFor("bot");
  await mkdir(home, { recursive: true });
  return { root, store, home, signal: new AbortController().signal };
}

it("counts nested regular files once and reports logical and allocated bytes", async () => {
  const { store, home, signal } = await fixture();
  const regular = path.join(home, "regular");
  const dir = path.join(home, "nested");
  const sparse = path.join(dir, "sparse");
  await mkdir(dir);
  await writeFile(regular, "test");
  await link(regular, path.join(dir, "alias"));
  await writeFile(sparse, "");
  await truncate(sparse, 4 * 1024 * 1024);
  const [a, b] = await Promise.all([
    lstat(regular, { bigint: true }),
    lstat(sparse, { bigint: true }),
  ]);

  expect(await inventoryLocalHome(store, "bot", signal)).toEqual({
    files: 2,
    logicalBytes: 4n + 4n * 1024n * 1024n,
    allocatedBytes: (a.blocks + b.blocks) * 512n,
    skippedEntries: 0,
  });
});

it("skips links within the home, including directory and dangling links", async () => {
  const { root, store, home, signal } = await fixture();
  const outside = path.join(root, "outside");
  await mkdir(outside);
  await writeFile(path.join(outside, "not-in-scope"), "fixture");
  await symlink(outside, path.join(home, "directory-link"), "junction");
  await symlink(path.join(outside, "not-in-scope"), path.join(home, "file-link"));
  await symlink(path.join(outside, "missing"), path.join(home, "dangling"));

  expect(await inventoryLocalHome(store, "bot", signal)).toEqual({
    files: 0,
    logicalBytes: 0n,
    allocatedBytes: 0n,
    skippedEntries: 3,
  });
});

it.each(["home", "parent"])("refuses a linked %s even within the same store", async (level) => {
  const { store, home, signal } = await fixture();
  const target = level === "home" ? home : path.dirname(home);
  const moved = `${target}-moved`;
  await rename(target, moved);
  await symlink(moved, target, "junction");

  await expect(inventoryLocalHome(store, "bot", signal)).rejects.toThrow("unlinked home");
});

it("refuses an escaping home ID and leaves interrupted commits untouched", async () => {
  const { store, home, signal } = await fixture();
  const previous = `${home}.previous`;
  await rename(home, previous);
  await writeFile(path.join(previous, "preserved"), "fixture");

  await expect(inventoryLocalHome(store, "../bot", signal)).rejects.toThrow("Invalid bot id");
  await expect(inventoryLocalHome(store, "bot", signal)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await lstat(previous)).isDirectory()).toBe(true);
  await expect(lstat(home)).rejects.toMatchObject({ code: "ENOENT" });
});
