import { expect, it } from "vitest";
import { browserCachePreflightReport } from "./browser-cache-preflight-result.js";

it.each([
  ["attached", 2],
  ["unconfirmed", 3],
  ["not_checked", 3],
] as const)("never greenlights a follow-on command for %s evidence", (attachment, exitCode) => {
  const result = browserCachePreflightReport({
    status: "preflight_only",
    attachment,
    entries: [],
    protectedProfileData: true,
  });
  expect(result.exitCode).toBe(exitCode);
  expect(result.report.detachment).toBe("unsupported_provider");
  expect(result.report.cleanupAuthorized).toBe(false);
});

it("returns nonzero for a busy or refused target", () => {
  expect(browserCachePreflightReport({ status: "busy" }).exitCode).toBe(2);
  expect(browserCachePreflightReport({ status: "target_refused" }).exitCode).toBe(3);
});
