import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import type { readEnhancedEndpoint } from "@rakazo/core/node/enhanced-local";
import {
  ENHANCED_DB,
  ENHANCED_DB_ROLE,
  ENHANCED_DB_SOCKET,
  enhancedDirectory,
  isEnhancedSecret,
  readEnhancedFile,
} from "@rakazo/core/node/enhanced-local";
import { createListenerPool } from "@rakazo/db";

function enhancedDatabaseUrl(socketDir: string, password: string) {
  const url = new URL(`postgresql://localhost/${ENHANCED_DB}`);
  url.username = ENHANCED_DB_ROLE;
  url.password = password;
  url.searchParams.set("host", socketDir);
  return url.href;
}

export async function enhancedApiConfig(
  root: string,
  endpoint: Awaited<ReturnType<typeof readEnhancedEndpoint>>,
) {
  const { databasePassword, authSecret, encryptionKey } = JSON.parse(
    await readEnhancedFile(root, "backend.json"),
  );
  if (![databasePassword, authSecret, encryptionKey].every(isEnhancedSecret))
    throw new Error("Enhanced backend requires private, independently generated secrets.");
  const socketDir = enhancedDirectory(path.join(root, "db"));
  const socket = path.join(socketDir, ENHANCED_DB_SOCKET);
  const info = await lstat(socket);
  if (!info.isSocket() || info.uid !== process.getuid?.())
    throw new Error("Enhanced PostgreSQL must use its dedicated private socket.");
  enhancedDirectory(path.join(root, "data"), true);
  enhancedDirectory(path.join(root, "tmp"), true);
  return enhancedApiEnvironment(root, endpoint.origin, socketDir, {
    databasePassword,
    authSecret,
    encryptionKey,
  });
}

export function enhancedApiEnvironment(
  root: string,
  origin: string,
  socketDir: string,
  secrets: { databasePassword: string; authSecret: string; encryptionKey: string },
) {
  return {
    NODE_ENV: "production",
    PATH: "/usr/bin:/bin",
    HOME: root,
    RAKAZO_ENV_FILE: "none",
    RAKAZO_ENHANCED_LOCAL: "1",
    TMPDIR: path.join(root, "tmp"),
    DATABASE_URL: enhancedDatabaseUrl(socketDir, secrets.databasePassword),
    DATA_DIR: path.join(root, "data"),
    WEB_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: secrets.authSecret,
    ENCRYPTION_KEY: secrets.encryptionKey,
    API_URL: origin,
    API_HOST: "127.0.0.1",
    SCREEN_PROXY_SECRET: randomBytes(32).toString("hex"),
    SANDBOX_PROVIDER: "local-vm",
    CLOUD_AGENT_PROVIDER: "none",
    AUTH_SOCIAL_ENABLED: "false",
    SIGNUPS_ENABLED: "false",
    RAKAZO_FIRST_ACCOUNT_SETUP: "false",
    USER_DEVICES_ENABLED: "false",
    PHONE_CALLS_ENABLED: "false",
    BROWSER_SYNC_ENABLED: "false",
    PLUGIN_REGISTRIES_ENABLED: "false",
    RELEASE_CHECK_ENABLED: "false",
    PUSH_PREVIEWS_ENABLED: "false",
    RAKAZO_LIVE_MODEL_CATALOG: "off",
  };
}

export async function openEnhancedApi(env: Awaited<ReturnType<typeof enhancedApiConfig>>) {
  process.env = { ...env };
  const pool = createListenerPool(env.DATABASE_URL, "rakazo-enhanced-db-check");
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      `SELECT current_database() = $1 AND current_user = $2 AND inet_server_addr() IS NULL
         AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls AS ok
       FROM pg_roles WHERE rolname = current_user`,
      [ENHANCED_DB, ENHANCED_DB_ROLE],
    );
    if (rows[0]?.ok !== true) throw new Error("Enhanced database role or socket does not match.");
  } finally {
    await pool.end();
  }

  const { createApp } = await import("./app.js");
  const { app, stop } = await createApp();
  return { request: getRequestListener(app.fetch), stop };
}
