import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { LocalAgentHomeStore, preflightLocalDockerHome } from "@rakazo/adapters";
import { createDb } from "@rakazo/db";
import { browserCachePreflightReport } from "./browser-cache-preflight-result.js";
import { localDockerHomeReader } from "./docker-home-attachments.js";

const usage = `Usage: pnpm exec tsx apps/api/src/cli/browser-cache-preflight.ts --offline --data-dir DIR
  --docker-socket SOCKET --space ID --owner ID --bot ID --computer ID
  --home-revision REVISION --preferences-revision REVISION|default
Requires RAKAZO_MAINTENANCE_DATABASE_URL for the selected local deployment.
DATA_DIR must be the deployment's configured absolute host path.
See docs/self-host-storage.md#offline-browser-cache-preflight.`;

function parseTarget() {
  const { values } = parseArgs({
    options: {
      offline: { type: "boolean" },
      "data-dir": { type: "string" },
      "docker-socket": { type: "string" },
      space: { type: "string" },
      owner: { type: "string" },
      bot: { type: "string" },
      computer: { type: "string" },
      "home-revision": { type: "string" },
      "preferences-revision": { type: "string" },
    },
  });
  const {
    offline,
    "data-dir": dataDir,
    "docker-socket": socket,
    space,
    owner,
    bot,
    computer,
    "home-revision": homeRevision,
    "preferences-revision": preferences,
  } = values;
  if (
    !offline ||
    !dataDir?.startsWith("/") ||
    !socket?.startsWith("/") ||
    !space ||
    !owner ||
    !bot ||
    !computer ||
    !homeRevision ||
    !preferences ||
    ![space, owner, bot, computer, homeRevision, preferences].every((value) =>
      /^[a-zA-Z0-9_-]{1,128}$/.test(value),
    )
  )
    throw new Error("Invalid preflight arguments");
  return {
    dataDir,
    socket,
    target: {
      spaceId: space,
      userId: owner,
      botId: bot,
      computerId: computer,
      homeRevision,
      preferencesRevision: preferences === "default" ? null : preferences,
    },
  };
}

function localDatabaseUrl() {
  const url = new URL(process.env.RAKAZO_MAINTENANCE_DATABASE_URL ?? "");
  if (
    !new Set(["postgresql:", "postgres:"]).has(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    !url.username ||
    !url.port ||
    !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error("Unsupported database endpoint");
  return url.href;
}

async function main() {
  const { dataDir, socket, target } = parseTarget();
  const url = localDatabaseUrl();
  const runtimeDataDir = process.env.DATA_DIR;
  if (!runtimeDataDir || !path.isAbsolute(runtimeDataDir)) throw new Error("Missing runtime root");
  const root = await realpath(runtimeDataDir);
  if (root !== (await realpath(dataDir)) || !(await lstat(root)).isDirectory())
    throw new Error("Selected root differs from the configured runtime root");
  const checkAttachment = await localDockerHomeReader(socket);
  const { prisma, pool } = createDb(url, {
    applicationName: "rakazo-browser-cache-preflight",
    poolMax: 1,
    encryptContent: false,
  });
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const result = await preflightLocalDockerHome(
      prisma,
      new LocalAgentHomeStore(root),
      target,
      abort.signal,
      checkAttachment,
    );
    abort.signal.throwIfAborted();
    const { exitCode, report } = browserCachePreflightReport(result);
    process.stdout.write(
      `${JSON.stringify(report, (_key, value) => (typeof value === "bigint" ? value.toString() : value))}\n`,
    );
    process.exitCode = exitCode;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    try {
      await prisma.$disconnect();
    } finally {
      await pool.end();
    }
  }
}

try {
  await main();
} catch {
  process.stderr.write(
    `Browser cache preflight could not complete. No cleanup authorized.\n${usage}\n`,
  );
  process.exitCode = 1;
}
