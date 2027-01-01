import { chmod, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { enhancedDirectory, readEnhancedFile } from "./enhanced-local.js";

test("Enhanced rejects shared data roots, file aliases, and publicly readable configuration", async () => {
  await using temporary = await mkdtempDisposable(path.join(tmpdir(), "enhanced-root-fixture-"));
  const root = await realpath(temporary.path);
  const owned = enhancedDirectory(path.join(root, "owned"), true);
  const foreign = enhancedDirectory(path.join(root, "foreign"), true);
  await symlink(foreign, path.join(root, "alias"), "dir");
  expect(() => enhancedDirectory(path.join(root, "alias"), true)).toThrow("private, unlinked");
  await writeFile(path.join(foreign, "endpoint.json"), "outside", { mode: 0o600 });
  await symlink(path.join(foreign, "endpoint.json"), path.join(owned, "endpoint.json"));
  await expect(readEnhancedFile(owned, "endpoint.json")).rejects.toThrow("unsafe");
  await writeFile(path.join(owned, "private.json"), "inside", { mode: 0o600 });
  await expect(readEnhancedFile(owned, "private.json")).resolves.toBe("inside");
  await chmod(path.join(owned, "private.json"), 0o644);
  await expect(readEnhancedFile(owned, "private.json")).rejects.toThrow("unsafe");
  await expect(readEnhancedFile(owned, "../foreign/endpoint.json")).rejects.toThrow("invalid");
});
