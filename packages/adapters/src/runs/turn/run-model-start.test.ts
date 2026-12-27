import { expect, it, vi } from "vitest";
import { aiRecipient } from "../../models/ai-consent.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { runModelBackups, startRunModel } from "./run-model-start.js";

it("starts on the authorized organization key without hosted model access", async () => {
  const load = vi.fn(async () => "fixture-organization-key");
  const deps = {
    prisma: {
      organizationModelConnection: {
        findFirst: async () => ({ secretId: "fixture", ciphertext: "sealed" }),
      },
      spaceMember: {
        findUnique: async () => ({
          member: { role: "member", organization: { modelCredits: null, billing: null } },
        }),
      },
    },
    secretStore: { load },
    billingEnabled: true,
  } as unknown as ExecutorDeps;
  const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };
  const backups = runModelBackups(deps, run, {}, false, vi.fn(), true);
  const result = await startRunModel(
    deps,
    run,
    {
      provider: "openai",
      id: "fixture-model",
      credential: null,
      thinkingLevel: null,
      connectionId: "organization:shared",
    },
    undefined,
    backups,
    vi.fn(),
  );
  expect(result.start?.resolved).toMatchObject({
    apiKey: "fixture-organization-key",
    billing: "organization",
  });
  await expect(backups.load()).resolves.toEqual([]);
});

it("fails a removed organization selection before reading saved personal backups", async () => {
  const findPersonalChoices = vi
    .fn()
    .mockResolvedValue([{ provider: "openai", modelId: "fixture-backup", position: 1 }]);
  const deps = {
    prisma: {
      organizationModelConnection: { findFirst: async () => null },
      userModelRoleChoice: { findMany: findPersonalChoices },
      spaceSettingOverride: { findUnique: async () => null },
    },
    billingEnabled: false,
  } as unknown as ExecutorDeps;
  const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };
  const backups = runModelBackups(deps, run, {}, false, vi.fn(), true);
  const result = await startRunModel(
    deps,
    run,
    {
      provider: "openai",
      id: "fixture-model",
      credential: null,
      thinkingLevel: null,
      connectionId: "organization:removed",
    },
    undefined,
    backups,
    vi.fn(),
  );
  expect(result.failure?.message).toBe(
    "Choose an available organization model or switch to your saved model.",
  );
  expect(findPersonalChoices).not.toHaveBeenCalled();
});

it("leaves out a backup whose provider the member declined in the Space", async () => {
  const declined = aiRecipient({ provider: "openai", use: "model" })!;
  const deps = {
    prisma: {
      userModelRoleChoice: {
        findMany: async () => [
          { provider: "anthropic", modelId: "fixture-primary", position: 0 },
          { provider: "openai", modelId: "fixture-declined", position: 1 },
          { provider: "google", modelId: "fixture-kept", position: 2 },
        ],
      },
      spaceSettingOverride: { findUnique: async () => null },
      aiDataDecision: { findMany: async () => [{ recipientKey: declined.key }] },
      userModelPreference: { findMany: async () => [] },
      userModelCredential: { findMany: async () => [] },
    },
    billingEnabled: false,
  } as unknown as ExecutorDeps;
  const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };
  const backups = await runModelBackups(deps, run, {}, false, vi.fn()).load();
  expect(backups.map((choice) => choice.modelId)).toEqual(["fixture-kept"]);
});

it("uses the turn's backup snapshot and still checks the member's declined providers", async () => {
  const declined = aiRecipient({ provider: "openai", use: "model" })!;
  const read = vi.fn();
  const deps = {
    prisma: {
      spaceSettingOverride: { findUnique: read },
      aiDataDecision: { findMany: async () => [{ recipientKey: declined.key }] },
      userModelPreference: { findMany: async () => [] },
      userModelCredential: { findMany: async () => [] },
    },
    billingEnabled: false,
  } as unknown as ExecutorDeps;
  const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };
  const kept = { provider: "google", modelId: "fixture-kept" };
  const choices = runModelBackups(deps, run, {}, false, vi.fn(), false, {
    primary: { provider: "anthropic", modelId: "fixture-primary" },
    backups: [{ provider: "openai", modelId: "fixture-declined" }, kept],
  });
  expect(await choices.load()).toEqual([kept]);
  expect(read).not.toHaveBeenCalled();
});

it("uses only a same-account research backup, preserves pins and retains the main fallback", async () => {
  const primary = { provider: "openai", modelId: "fixture-primary", credentialId: "account" };
  const other = { ...primary, modelId: "gpt-6-luna", credentialId: "other" };
  const small = { ...other, credentialId: "account" };
  const deps = {
    prisma: {
      userModelRoleChoice: {
        findMany: async () =>
          [primary, other, small].map((entry, position) => ({ ...entry, position })),
      },
      spaceSettingOverride: { findUnique: async () => null },
      aiDataDecision: { findMany: async () => [] },
      userModelPreference: { findMany: async () => [] },
      userModelCredential: { findMany: async () => [] },
    },
    billingEnabled: false,
  } as unknown as ExecutorDeps;
  const run = { id: "r", userId: "u", spaceId: "s", modelPinned: false };
  const backups = runModelBackups(deps, run, {}, false, vi.fn());
  expect(await backups.researchRoute({ ...primary, thinkingLevel: "high" })).toBeUndefined();
  expect(await backups.researchRoute({ ...primary, credentialId: "different" })).toEqual({
    id: primary.modelId,
    thinkingLevel: "low",
  });
  expect(await backups.researchRoute(primary)).toEqual({ id: small.modelId, thinkingLevel: "low" });
  expect((await backups.load())[0]).toEqual(primary);
  expect(
    await runModelBackups(deps, { ...run, modelPinned: true }, {}, false, vi.fn()).researchRoute(
      primary,
    ),
  ).toBeUndefined();
});
