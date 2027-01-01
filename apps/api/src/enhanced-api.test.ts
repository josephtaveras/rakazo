import { once } from "node:events";
import http from "node:http";
import { DESKTOP_STACK_CHALLENGE_HEADER } from "@rakazo/core/node/desktop-stack-identity";
import { ENHANCED_CLIENT_HEADER } from "@rakazo/core/node/enhanced-local";
import { expect, test } from "vitest";
import { enhancedApiEnvironment } from "./enhanced-api.js";
import { requireEnhancedClient } from "./enhanced-request.js";
import { loadEnv, withEnvOverrides } from "./env.js";

test("production Enhanced environment fixes the provider and creates a private DB socket URL", () => {
  const root = "/tmp/enhanced-fixture";
  const origin = "https://127.0.0.1:49843";
  const env = loadEnv(
    enhancedApiEnvironment(root, origin, root + "/db", {
      databasePassword: "a".repeat(64),
      authSecret: "b".repeat(64),
      encryptionKey: "c".repeat(64),
    }),
  );
  expect(env).toMatchObject({
    sandboxProvider: "local-vm",
    sandboxOptions: { enhancedLocal: true },
    cloudAgentProvider: "none",
    firstAccountSetup: false,
    userDevicesEnabled: false,
    webOrigin: origin,
  });
  const db = new URL(env.databaseUrl);
  expect(db.username).toBe("rakazo_enhanced_app");
  expect(db.pathname).toBe("/rakazo_enhanced");
  expect(db.searchParams.get("host")).toBe(root + "/db");
  const override = withEnvOverrides(env, {
    sandboxProvider: "docker",
    sandboxOptions: { localVmCli: "foreign", hostComputerUrl: "https://example.invalid" },
    userDevicesEnabled: true,
  });
  expect(override.sandboxProvider).toBe("local-vm");
  expect(override.userDevicesEnabled).toBe(false);
  expect(override.sandboxOptions).toEqual({ enhancedLocal: true });
  expect(() => loadEnv({ RAKAZO_ENHANCED_LOCAL: "1", SANDBOX_PROVIDER: "docker" })).toThrow(
    "local-vm",
  );
});

test("only authenticated requests reach the API and the proof path strips the private header too", async () => {
  const secret = "a".repeat(64);
  const calls: Array<{ url?: string; headers: string[] }> = [];
  const server = http.createServer(
    requireEnhancedClient(secret, (request, response) => {
      calls.push({ url: request.url, headers: [...request.rawHeaders] });
      response.end("fixture");
    }),
  );
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no port.");
    const origin = `http://127.0.0.1:${address.port}`;
    const setup = "/api/auth/first-account";
    const proof = "/.well-known/rakazo-desktop-stack";
    expect((await fetch(origin + setup, { method: "POST" })).status).toBe(403);
    expect(
      (await fetch(origin + setup, { headers: { [ENHANCED_CLIENT_HEADER]: "b".repeat(64) } }))
        .status,
    ).toBe(403);
    expect((await fetch(origin + proof)).status).toBe(403);
    expect(
      (
        await fetch(origin + proof + "?path=bad", {
          headers: { [DESKTOP_STACK_CHALLENGE_HEADER]: "c".repeat(64) },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(origin + proof, {
          headers: { [DESKTOP_STACK_CHALLENGE_HEADER]: "c".repeat(64) },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(origin + setup, {
          method: "POST",
          headers: { [ENHANCED_CLIENT_HEADER]: secret },
        })
      ).status,
    ).toBe(200);
    expect(calls.map(({ url }) => url)).toEqual([proof, setup]);
    expect(calls[1]?.headers.map((header) => header.toLowerCase())).not.toContain(
      ENHANCED_CLIENT_HEADER,
    );
    expect(calls[1]?.headers).not.toContain(secret);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
