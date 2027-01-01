import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  assertEnhancedManifest,
  buildEnhancedEntries,
  enhancedPackageMetadata,
} from "../../../scripts/enhanced-package.js";

test("requires the same Enhanced revision inside the backend archive", () => {
  const revision = "a".repeat(40);
  const manifest = {
    edition: "enhanced",
    version: "0.49.0",
    revision,
    entrypoints: { enhanced: "apps/api/dist/enhanced.js" },
  };
  expect(() => assertEnhancedManifest(manifest, "0.49.0", revision)).not.toThrow();
  expect(() =>
    assertEnhancedManifest({ ...manifest, revision: "b".repeat(40) }, "0.49.0", revision),
  ).toThrow("identity does not match");
  expect(() =>
    assertEnhancedManifest(
      { ...manifest, entrypoints: { api: "apps/api/dist/index.js" } },
      "0.49.0",
      revision,
    ),
  ).toThrow();
});

test("Enhanced builds an independent entry without stock startup, protocols or updates", async () => {
  const fuses = {
    runAsNode: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
  };
  const pkg = enhancedPackageMetadata("0.49.0", "45.7.0", fuses);
  expect(pkg).toMatchObject({
    name: "rakazo-enhanced",
    productName: "Rakazo Enhanced",
    main: "dist/enhanced.js",
    build: { appId: "dev.rakazo.enhanced.desktop", publish: null, electronFuses: fuses },
  });
  expect(pkg.build).not.toHaveProperty("protocols");
  expect(pkg.build).not.toHaveProperty("beforePack");
  await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-enhanced-build-"));
  const pin = { revision: "a".repeat(40), sha256: "b".repeat(64), size: 23 };
  await buildEnhancedEntries(dir.path, pin);
  const entry = await readFile(path.join(dir.path, pkg.main), "utf8");
  expect(entry).toContain(`${pin.revision}.${pin.sha256}`);
  expect(entry).not.toMatch(
    /setAsDefaultProtocolClient|electron-updater|launchDockerApp|resolveContainerRuntime|page-app\.js/,
  );
  expect(entry.indexOf('setPath("sessionData"')).toBeGreaterThan(0);
  expect(entry.indexOf('setPath("sessionData"')).toBeLessThan(
    entry.indexOf("await app.whenReady()"),
  );
});
