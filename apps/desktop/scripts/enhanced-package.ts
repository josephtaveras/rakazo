import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { EnhancedBuildPin } from "@rakazo/core/node/enhanced-local";
import { ENHANCED_APP_ID, ENHANCED_NAME } from "@rakazo/core/node/enhanced-local";
import { build } from "esbuild";

const desktop = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(desktop, "../..");

export function enhancedPackageMetadata(
  version: string,
  electronVersion: string,
  electronFuses: Record<string, boolean>,
) {
  return {
    name: "rakazo-enhanced",
    productName: ENHANCED_NAME,
    version,
    private: true,
    type: "module",
    main: "dist/enhanced.js",
    build: {
      appId: ENHANCED_APP_ID,
      electronVersion,
      electronFuses,
      files: ["dist/enhanced.js", "package.json"],
      extraResources: [{ from: "enhanced", to: "enhanced" }],
      publish: null,
      mac: { target: [{ target: "dir", arch: ["arm64"] }] },
    },
  };
}

export async function buildEnhancedEntries(output: string, pin: EnhancedBuildPin) {
  const base = { bundle: true, platform: "node", format: "esm", target: "node24" } as const;
  await Promise.all([
    build({
      ...base,
      entryPoints: [path.join(desktop, "src/main/enhanced/main.ts")],
      outfile: path.join(output, "dist/enhanced.js"),
      external: ["electron"],
      define: { ENHANCED_BUILD_IDENTITY: JSON.stringify(`${pin.revision}.${pin.sha256}`) },
    }),
    build({
      ...base,
      entryPoints: [path.join(desktop, "scripts/enhanced-backend-launch.ts")],
      outfile: path.join(output, "enhanced/launch-backend.mjs"),
      define: { ENHANCED_BUILD_PIN: JSON.stringify(pin) },
    }),
  ]);
}

export function assertEnhancedManifest(
  manifest: { edition?: string; version?: string; revision?: string; entrypoints?: unknown },
  version: string,
  revision: string,
) {
  assert(
    manifest.edition === "enhanced" &&
      manifest.version === version &&
      manifest.revision === revision,
    "The embedded Enhanced backend identity does not match.",
  );
  assert.deepEqual(manifest.entrypoints, { enhanced: "apps/api/dist/enhanced.js" });
}

async function archivePin(archive: string) {
  await using handle = await open(
    archive,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const info = await handle.stat();
  assert(info.isFile() && info.size > 0);
  const hash = createHash("sha256");
  for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
  return { size: info.size, sha256: hash.digest("hex") };
}

async function stage(backendDirectory: string, parentDirectory: string) {
  assert(process.platform === "darwin" && process.arch === "arm64");
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-optional-locks", ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  assert.equal(git("status", "--porcelain=v1"), "", "Use the reviewed, clean candidate checkout.");
  const revision = git("rev-parse", "HEAD");
  assert.match(revision, /^[a-f0-9]{40}$/);
  const parent = await realpath(parentDirectory);
  assert(
    parent !== repo && !parent.startsWith(repo + path.sep),
    "Stage outside the product checkout.",
  );

  const pkg = JSON.parse(await readFile(path.join(desktop, "package.json"), "utf8"));
  const descriptor = JSON.parse(
    await readFile(path.join(backendDirectory, "server-bundle.json"), "utf8"),
  );
  assert(
    descriptor.url === null &&
      descriptor.revision === revision &&
      descriptor.version === pkg.version,
  );
  const archive = path.join(
    backendDirectory,
    `rakazo-enhanced-server-darwin-arm64-${pkg.version}.tar.xz`,
  );
  const pin = { revision, ...(await archivePin(archive)) };
  assert(pin.sha256 === descriptor.sha256 && pin.size === descriptor.size, "Backend pin mismatch.");

  process.umask(0o077);
  const output = await mkdtemp(path.join(parent, "rakazo-enhanced-"));
  await mkdir(path.join(output, "enhanced"), { mode: 0o700 });
  const resource = path.join(output, "enhanced/server.tar.xz");
  await copyFile(archive, resource, constants.COPYFILE_EXCL);
  assert.deepEqual(await archivePin(resource), { sha256: pin.sha256, size: pin.size });
  const manifest = JSON.parse(
    execFileSync("/usr/bin/tar", ["-xOf", resource, "rakazo-server/manifest.json"], {
      encoding: "utf8",
      maxBuffer: 8192,
    }),
  );
  assertEnhancedManifest(manifest, pkg.version, revision);
  await buildEnhancedEntries(output, pin);
  const metadata = enhancedPackageMetadata(
    pkg.version,
    pkg.devDependencies.electron,
    pkg.build.electronFuses,
  );
  await writeFile(path.join(output, "package.json"), JSON.stringify(metadata, null, 2) + "\n");
  await writeFile(path.join(output, "enhanced/pin.json"), JSON.stringify(pin, null, 2) + "\n");
  console.log(output);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [backend, parent] = process.argv.slice(2);
  if (!backend || !parent)
    throw new Error("Usage: enhanced-package.ts <backend-output> <private-staging-parent>");
  await stage(backend, parent);
}
