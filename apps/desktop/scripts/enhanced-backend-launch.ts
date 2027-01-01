import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream, realpathSync } from "node:fs";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import type { EnhancedBuildPin } from "@rakazo/core/node/enhanced-local";
import {
  ENHANCED_DB_SOCKET,
  enhancedDirectory,
  enhancedRoot,
  readEnhancedEndpoint,
} from "@rakazo/core/node/enhanced-local";

declare const ENHANCED_BUILD_PIN: EnhancedBuildPin;

function run(command: string, argv: string[], env: Record<string, string>, forwardSignals = false) {
  const child = spawn(command, argv, { env, stdio: "inherit", shell: false });
  return new Promise<number>((resolve, reject) => {
    const interrupt = () => child.kill("SIGINT");
    const terminate = () => child.kill("SIGTERM");
    if (forwardSignals) {
      process.once("SIGINT", interrupt);
      process.once("SIGTERM", terminate);
    }
    child.once("error", reject);
    child.once("exit", (code) => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
      resolve(code ?? 1);
    });
  });
}

async function copyVerifiedArchive(destination: string) {
  await using input = await open(
    path.join(import.meta.dirname, "server.tar.xz"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const info = await input.stat();
  assert(info.isFile() && info.size === ENHANCED_BUILD_PIN.size);
  const hash = createHash("sha256");
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > ENHANCED_BUILD_PIN.size) return done(new Error("Enhanced archive changed."));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(
    input.createReadStream({ autoClose: false }),
    check,
    createWriteStream(destination, { flags: "wx", mode: 0o600 }),
  );
  assert(size === ENHANCED_BUILD_PIN.size && hash.digest("hex") === ENHANCED_BUILD_PIN.sha256);
}

export function enhancedBackendPolicy(root: string, userHome: string, port: number) {
  const quoted = JSON.stringify;
  const socket = path.join(root, "db", ENHANCED_DB_SOCKET);
  const applicationSupport = path.dirname(root);
  // Node resolves the entrypoint through these directories before it can load the backend.
  const ancestors = [userHome, path.dirname(applicationSupport), applicationSupport]
    .map((directory) => `(literal ${quoted(directory)})`)
    .join(" ");
  return `(version 1)
(allow default)
(deny network*)
(allow network-bind (local ip "localhost:${port}"))
(allow network-inbound (local ip "localhost:${port}"))
(allow network-outbound (remote unix-socket (literal ${quoted(socket)})))
(deny file-write* (require-not (subpath ${quoted(root)})))
(deny file-read* (require-all (subpath ${quoted(userHome)}) (require-not (subpath ${quoted(root)}))))
(allow file-read-metadata ${ancestors})
(deny process-fork)`;
}

async function main() {
  assert(
    process.platform === "darwin" &&
      process.arch === "arm64" &&
      Number(process.versions.node.split(".")[0]) >= 24 &&
      !process.versions.electron,
  );
  const node = await realpath(process.execPath);
  const userHome = await realpath(userInfo().homedir);
  if (node.startsWith(userHome + path.sep))
    throw new Error("Use a trusted Node installation outside your home directory.");
  const root = enhancedDirectory(enhancedRoot());
  const { port } = await readEnhancedEndpoint(root);
  const runRoot = await mkdtemp(path.join(root, "backend-"));
  const env = { HOME: root, PATH: "/usr/bin:/bin", TMPDIR: runRoot };
  const policy = enhancedBackendPolicy(root, userHome, port);
  try {
    const archive = path.join(runRoot, "server.tar.xz");
    await copyVerifiedArchive(archive);
    assert.equal(await run("/usr/bin/tar", ["-xJf", archive, "-C", runRoot], env), 0);
    process.exitCode = await run(
      "/usr/bin/sandbox-exec",
      [
        "-p",
        policy,
        node,
        path.join(runRoot, "rakazo-server/apps/api/dist/enhanced.js"),
        ENHANCED_BUILD_PIN.revision,
        ENHANCED_BUILD_PIN.sha256,
      ],
      env,
      true,
    );
  } finally {
    await rm(runRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    await main();
  } catch {
    process.stderr.write("Rakazo Enhanced could not verify or start its private backend.\n");
    process.exitCode = 1;
  }
}
