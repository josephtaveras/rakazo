import { stackIdentityProof } from "@rakazo/core/node/desktop-stack-identity";
import { expect, test } from "vitest";
import { enhancedBackendMatches, isEnhancedOrigin } from "./backend-proof.js";

test("accepts only an owned backend proof for the exact revision and archive", () => {
  const endpoint = { origin: "https://127.0.0.1:49843", token: "a".repeat(64) };
  const imageTag = `${"b".repeat(40)}.${"c".repeat(64)}`;
  const challenge = "d".repeat(64);
  const subject = { imageTag, challenge, host: "127.0.0.1:49843" };
  const proof = stackIdentityProof(endpoint.token, subject);
  expect(enhancedBackendMatches(endpoint, imageTag, challenge, { imageTag, proof })).toBe(true);
  expect(
    enhancedBackendMatches(endpoint, imageTag, challenge, {
      imageTag,
      proof: stackIdentityProof("e".repeat(64), subject),
    }),
  ).toBe(false);
  expect(enhancedBackendMatches(endpoint, imageTag, "e".repeat(64), { imageTag, proof })).toBe(
    false,
  );
  expect(
    enhancedBackendMatches(endpoint, `${"f".repeat(40)}.${"c".repeat(64)}`, challenge, {
      imageTag,
      proof,
    }),
  ).toBe(false);
  expect(
    enhancedBackendMatches(
      { ...endpoint, origin: "https://127.0.0.1:49844" },
      imageTag,
      challenge,
      { imageTag, proof },
    ),
  ).toBe(false);
  expect(
    enhancedBackendMatches(endpoint, `${"b".repeat(40)}.${"e".repeat(64)}`, challenge, {
      imageTag,
      proof,
    }),
  ).toBe(false);
});

test("the Electron credential hook is limited to the exact HTTPS origin", () => {
  const origin = "https://127.0.0.1:49843";
  expect(isEnhancedOrigin(origin + "/rpc/notifications/subscribe", origin)).toBe(true);
  for (const url of [
    "http://127.0.0.1:49843",
    "https://localhost:49843",
    "https://127.0.0.1:45173",
    "https://example.invalid",
    "https://other@127.0.0.1:49843",
  ])
    expect(isEnhancedOrigin(url, origin)).toBe(false);
});
