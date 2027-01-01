import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const supported = process.platform === "darwin" || process.platform === "linux";
const wrapper = new URL("../../../../infra/sandboxes/computer/rakazo-browser", import.meta.url);
const cacheSize = "--disk-cache-size=134217728";

function fixture() {
  const scratch = mkdtempDisposableSync(path.join(tmpdir(), "rakazo-browser-cache-"));
  const root = realpathSync(scratch.path);
  const temp = path.join(root, "runtime");
  const data = path.join(root, "data");
  const home = path.join(data, "homes", "team");
  const bin = path.join(root, "bin");
  const script = path.join(bin, "rakazo-browser");
  for (const directory of [temp, home, bin]) mkdirSync(directory, { recursive: true });
  // Redirect all runtime state to the fixture. The installed wrapper never uses TMPDIR.
  writeFileSync(
    script,
    readFileSync(wrapper, "utf8")
      .replaceAll("/tmp/rakazo/", `${temp}/rakazo/`)
      .replaceAll("/var/tmp/rakazo-browser-", `${temp}/optional-`)
      .replace("os.path.realpath('/tmp')", `os.path.realpath(${JSON.stringify(temp)})`),
    { mode: 0o700 },
  );
  writeFileSync(path.join(bin, "chromium"), "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", { mode: 0o700 });
  const launch = (...args: string[]) =>
    spawnSync(script, args, {
      cwd: root,
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, DISPLAY: ":93", TMPDIR: home },
      encoding: "utf8",
      timeout: 8_000,
    });
  return { ...scratch, root, temp, data, home, launch };
}

function argumentsFrom(result: ReturnType<ReturnType<typeof fixture>["launch"]>) {
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trimEnd().split("\n");
}

function cachePath(args: string[]) {
  const values = args.filter((arg) => arg.startsWith("--disk-cache-dir="));
  expect(values).toHaveLength(1);
  return values[0]!.slice("--disk-cache-dir=".length);
}

describe.skipIf(!supported)("managed Chromium launch disk cache", () => {
  it("holds a stable private budget for each effective profile and keeps the original user-data path", () => {
    using test = fixture();
    const first = path.join(test.home, "one", "same name");
    const second = path.join(test.home, "two", "same name");
    for (const profile of [first, second]) mkdirSync(profile, { recursive: true });
    const a = argumentsFrom(test.launch(`--user-data-dir=${first}`));
    const b = argumentsFrom(test.launch("--user-data-dir", second));
    const nested = argumentsFrom(
      test.launch(`--user-data-dir=${first}`, "--profile-directory=Profile 2"),
    );
    expect(a.filter((arg) => arg.startsWith("--disk-cache-size="))).toEqual([cacheSize]);
    expect(a).toContain(`--user-data-dir=${first}`);
    expect(b.slice(-2)).toEqual(["--user-data-dir", second]);
    expect(nested).toContain("--profile-directory=Profile 2");
    const caches = [cachePath(a), cachePath(b), cachePath(nested)];
    expect(new Set(caches).size).toBe(3);
    for (const cache of caches) {
      expect(cache.startsWith(`${test.temp}/rakazo-chromium-cache-`)).toBe(true);
      expect(lstatSync(cache).mode & 0o777).toBe(0o700);
      expect(lstatSync(path.dirname(cache)).mode & 0o777).toBe(0o700);
    }
    const alias = path.join(test.root, "alias");
    symlinkSync(first, alias, "dir");
    expect(cachePath(argumentsFrom(test.launch(`--user-data-dir=${alias}`)))).toBe(caches[0]);
    expect(cachePath(argumentsFrom(test.launch(`--user-data-dir=${first}`)))).toBe(caches[0]);
  });

  it("preserves explicit directory and size overrides independently, including split arguments", () => {
    using test = fixture();
    const custom = path.join(test.root, "explicit cache");
    const dir = argumentsFrom(test.launch(`--disk-cache-dir=${custom}`));
    expect(cachePath(dir)).toBe(custom);
    expect(dir).toContain(cacheSize);
    expect(existsSync(custom)).toBe(false);
    const size = argumentsFrom(test.launch("--disk-cache-size=999"));
    expect(size).not.toContain(cacheSize);
    expect(size).toContain("--disk-cache-size=999");
    expect(cachePath(size).startsWith(`${test.temp}/`)).toBe(true);
    const split = ["--disk-cache-dir", custom, "--disk-cache-size", "0"];
    expect(argumentsFrom(test.launch(...split)).slice(-split.length)).toEqual(split);
    const positional = argumentsFrom(test.launch("--", "--disk-cache-size=1"));
    expect(positional).toContain(cacheSize);
    expect(positional.slice(-2)).toEqual(["--", "--disk-cache-size=1"]);
  });

  it.each(["root", "profile"] as const)("refuses a preplanted %s cache symlink", (entry) => {
    using test = fixture();
    const victim = path.join(test.home, "protected");
    mkdirSync(victim);
    const file = path.join(victim, "session");
    writeFileSync(file, "keep");
    const root = path.join(test.temp, `rakazo-chromium-cache-${process.geteuid?.()}`);
    const target = entry === "root" ? root : cachePath(argumentsFrom(test.launch()));
    if (entry === "profile") {
      // Keep the original directory intact and put the symlink at the name Chromium would open.
      renameSync(target, `${target}-fixture`);
    }
    symlinkSync(victim, target, "dir");
    const result = test.launch();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("could not prepare a private Chromium disk cache");
    expect(result.stdout).toBe("");
    expect(readFileSync(file, "utf8")).toBe("keep");
    expect(lstatSync(target).isSymbolicLink()).toBe(true);
  });

  it("leaves the cache outside the appdata archive while preserving profile and agent files", () => {
    using test = fixture();
    const profile = path.join(test.home, ".browser-profiles", "chromium-screen-93");
    const durable = [
      "Default/Network/Cookies",
      "Default/Login Data",
      "Default/History",
      "Default/IndexedDB/site/db",
      "Default/Service Worker/CacheStorage/site/entry",
    ];
    for (const name of durable) {
      const file = path.join(profile, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "persistent profile state");
    }
    writeFileSync(path.join(test.home, "agent-state"), "persistent agent state");
    const args = argumentsFrom(test.launch());
    expect(args).toContain(`--user-data-dir=${profile}`);
    for (const file of durable)
      expect(readFileSync(path.join(profile, file), "utf8")).toBe("persistent profile state");
    const cache = cachePath(args);
    writeFileSync(path.join(cache, "disposable-http-entry"), "cache payload");
    const archive = path.join(test.root, "appdata.tgz");
    const packed = spawnSync("tar", ["-czf", archive, "-C", test.data, "."], {
      encoding: "utf8",
      timeout: 8_000,
    });
    expect(packed.status, packed.stderr).toBe(0);
    const listed = spawnSync("tar", ["-tzf", archive], { encoding: "utf8", timeout: 8_000 });
    expect(listed.status, listed.stderr).toBe(0);
    for (const file of durable) expect(listed.stdout).toContain(`/${file}`);
    expect(listed.stdout).toContain("/agent-state");
    expect(listed.stdout).not.toContain("disposable-http-entry");
    expect(readFileSync(path.join(cache, "disposable-http-entry"), "utf8")).toBe("cache payload");
  });
});
