import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { enhancedBackendPolicy } from "../../../scripts/enhanced-backend-launch.js";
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
  const endpointRead = entry.search(/await readEnhancedEndpoint\d*\(/);
  for (const name of ["userData", "sessionData", "crashDumps"]) {
    const pathSelection = entry.indexOf(`setPath("${name}"`);
    expect(pathSelection).toBeGreaterThan(0);
    expect(pathSelection).toBeLessThan(endpointRead);
  }
  // Electron waits for its ESM entry to finish evaluating before emitting ready.
  const hasTopLevelAwait = execFileSync(
    process.execPath,
    [
      "--experimental-vm-modules",
      "--input-type=module",
      "-e",
      `import { readFileSync } from "node:fs";
       import { SourceTextModule } from "node:vm";
       console.log(new SourceTextModule(readFileSync(0, "utf8")).hasTopLevelAwait());`,
    ],
    { input: entry, encoding: "utf8", timeout: 10_000 },
  );
  expect(hasTopLevelAwait.trim()).toBe("false");
});

test.skipIf(process.platform !== "darwin")(
  "Enhanced Seatbelt resolves the entrypoint without exposing ancestor contents or sibling paths",
  async () => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-enhanced-seatbelt-"));
    const home = await realpath(dir.path);
    const library = path.join(home, "Library");
    const applicationSupport = path.join(library, "Application Support");
    const root = path.join(applicationSupport, "Rakazo Enhanced");
    const sibling = path.join(applicationSupport, "unrelated");
    await mkdir(root, { recursive: true });
    await writeFile(sibling, "synthetic unrelated contents");
    const entry = path.join(root, "backend.mjs");
    await writeFile(
      entry,
      `
        import assert from "node:assert/strict";
        import { lstatSync, readFileSync, readdirSync } from "node:fs";
        const [, , sibling, ...ancestors] = process.argv;
        for (const ancestor of ancestors) {
          assert(lstatSync(ancestor).isDirectory());
          assert.throws(() => readdirSync(ancestor), { code: "EPERM" });
        }
        assert.throws(() => lstatSync(sibling), { code: "EPERM" });
        assert.throws(() => readFileSync(sibling), { code: "EPERM" });
        console.log("backend entrypoint reached");
      `,
    );

    const output = execFileSync(
      "/usr/bin/sandbox-exec",
      [
        "-p",
        enhancedBackendPolicy(root, home, 49167),
        await realpath(process.execPath),
        entry,
        sibling,
        home,
        library,
        applicationSupport,
      ],
      { encoding: "utf8", env: { HOME: root, PATH: "/usr/bin:/bin" }, timeout: 10_000 },
    );
    expect(output.trim()).toBe("backend entrypoint reached");
  },
);
