import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtempDisposable, realpath, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { browserProfilePathForScreen } from "@rakazo/core/node/desktop-runtime";
import { homeRevisionPath, withLocalHomeAttach } from "@rakazo/core/node/local-home-lock";
import { deferred } from "@rakazo/core/test-async";
import { computerHomeKey } from "@rakazo/db";
import { expect, it, onTestFinished } from "vitest";
import { LocalAgentHomeStore } from "./home.js";
import type { BrowserCacheScope } from "./home-browser-cache.js";
import { previewBrowserCaches } from "./home-browser-cache.js";
import { observeOwnedDockerHome } from "./home-maintenance.js";
import { tryHomeReviewLock } from "./home-review-lock.js";

const supported = process.platform === "darwin" || process.platform === "linux";

async function homeFixture(root: string, userId = "owner") {
  const owner = { spaceId: "space", userId };
  const store = new LocalAgentHomeStore(root);
  const homeKey = computerHomeKey({ mode: "team", ...owner });
  const old = new Date("2000-01-01T00:00:00Z");
  const scope: BrowserCacheScope = {
    membership: { ...owner, id: "membership", role: "owner" },
    bot: { ...owner, id: "bot", computerId: "computer", archivedAt: null, updatedAt: old },
    computer: {
      ...owner,
      id: "computer",
      scope: "team",
      homeKey,
      kind: "docker",
      state: "stopped",
      updatedAt: old,
      homeRevision: "fixture",
      screenGeneration: 1,
      providerRef: null,
      runningSince: null,
      pendingCreateKey: null,
      controlHolder: "none",
      controlLeaseId: null,
      maintenanceId: null,
      homeBackupPendingAt: null,
      homeDiskMountTokenId: null,
      activeExecutionLeases: 0,
    },
  };
  scope.computer.homeRevision = await store.withRevisionWrite(homeKey, (_, publish) => publish());
  const home = store.pathFor(homeKey);
  const cache = path.join(
    home,
    ".browser-profiles",
    path.basename(browserProfilePathForScreen("bot")),
    "Default",
    "Cache",
  );
  const file = path.join(cache, "fixture");
  await mkdir(cache, { recursive: true });
  await writeFile(file, "data");
  await Promise.all([file, cache].map((entry) => utimes(entry, old, old)));
  return {
    home,
    homeKey,
    store,
    preview: (readScope = async () => scope) =>
      previewBrowserCaches(store, { ...owner, signal: new AbortController().signal }, readScope, {
        optedIn: true,
      }),
    scope,
    preflight: (
      check: Parameters<typeof observeOwnedDockerHome>[4],
      readScope = async () => scope,
      signal = new AbortController().signal,
    ) =>
      observeOwnedDockerHome(
        store,
        {
          ...owner,
          botId: scope.bot.id,
          computerId: scope.computer.id,
          homeRevision: scope.computer.homeRevision,
          preferencesRevision: null,
        },
        signal,
        readScope,
        check,
      ),
  };
}

function writer(root: string, homeKey: string, mode: "hold" | "publish") {
  const child = fork(
    fileURLToPath(new URL("./home-review-lock.test-support.ts", import.meta.url)),
    [root, homeKey, mode],
    {
      execArgv: ["--import", "tsx"],
      env: { PATH: process.env.PATH, NODE_ENV: "test", RAKAZO_ENV_FILE: "none" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const attempting = deferred<void>();
  const holding = deferred<void>();
  child.on("message", (message) => {
    if (message === "attempting") attempting.resolve();
    if (message === "holding") holding.resolve();
  });
  const exited = once(child, "exit");
  const waitFor = (phase: ReturnType<typeof deferred<void>>) =>
    Promise.race([
      phase.promise,
      exited.then(([code, signal]) => {
        throw new Error(`Fixture writer exited before acquisition (${code ?? signal})`);
      }),
    ]);
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  });
  return { child, attempted: () => waitFor(attempting), acquired: () => waitFor(holding), exited };
}

it.skipIf(!supported)(
  "withholds a cross-process writer before it changes files and recovers after SIGKILL",
  async () => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-home-lock-"));
    const first = await homeFixture(dir.path);
    const second = await homeFixture(dir.path, "other");
    const active = writer(dir.path, first.homeKey, "hold");
    await active.acquired();
    expect(first.store.isWriting(first.homeKey)).toBe(false);
    expect((await first.preview()).entries.map(({ reason }) => reason)).toEqual(
      Array(3).fill("activity_unconfirmed"),
    );
    expect((await second.preview()).entries[0]?.status).toBe("candidate");
    await first.store.withRevisionWrite(first.homeKey, async () => {});
    expect((await first.preview()).entries[0]?.reason).toBe("activity_unconfirmed");
    active.child.kill("SIGKILL");
    expect(await active.exited).toEqual([null, "SIGKILL"]);
    expect((await first.preview()).entries[0]?.status).toBe("candidate");
  },
);

it.skipIf(!supported)(
  "keeps a writer out of a held review without blocking another home",
  async () => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-home-lock-"));
    const first = await homeFixture(dir.path);
    const second = await homeFixture(dir.path, "other");
    const review = await tryHomeReviewLock(first.home);
    if (typeof review === "string") throw new Error("Review lock unavailable");
    await using hold = review.handle;
    const waiting = writer(dir.path, first.homeKey, "publish");
    await waiting.attempted();
    const entered = waiting.acquired();
    await expect(withLocalHomeAttach(first.home, async () => "attached")).resolves.toBeUndefined();
    await expect(withLocalHomeAttach(second.home, async () => "attached")).resolves.toEqual({
      value: "attached",
    });
    await second.store.withRevisionWrite(second.homeKey, async () => {});
    expect(await Promise.race([entered.then(() => true), setTimeout(150, false)])).toBe(false);
    await hold.close();
    await entered;
    expect(await waiting.exited).toEqual([0, null]);
    await expect(withLocalHomeAttach(first.home, async () => "attached")).resolves.toEqual({
      value: "attached",
    });
  },
);

it.skipIf(!supported).each(["hold", "publish"] as const)(
  "discards review evidence when a writer enters during final scope lookup (%s)",
  async (mode) => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-home-lock-"));
    const fixture = await homeFixture(dir.path);
    let reads = 0;
    let release = async () => {};
    const report = await fixture.preview(async () => {
      if (++reads === 2) {
        const late = writer(dir.path, fixture.homeKey, mode);
        await late.acquired();
        if (mode === "hold") {
          release = async () => {
            late.child.send("release");
            expect(await late.exited).toEqual([0, null]);
          };
        } else {
          expect(await late.exited).toEqual([0, null]);
        }
      }
      return fixture.scope;
    });
    await release();
    expect(reads).toBe(2);
    expect(report.entries.map(({ reason }) => reason)).toEqual(
      Array(3).fill("activity_unconfirmed"),
    );
  },
);

it.skipIf(!supported)(
  "holds the exact home during an advisory engine read and releases the writer",
  async () => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-offline-lock-"));
    const fixture = await homeFixture(dir.path);
    const other = await homeFixture(dir.path, "other");
    const waiting = deferred<ReturnType<typeof writer>>();
    let checks = 0;
    const review = await fixture.preflight(async (home) => {
      expect(home).toBe(await realpath(fixture.home));
      if (++checks === 1) {
        waiting.resolve(writer(dir.path, fixture.homeKey, "publish"));
        await (await waiting.promise).attempted();
        await other.store.withRevisionWrite(other.homeKey, async () => {});
      }
      const entered = (await waiting.promise).acquired();
      expect(await Promise.race([entered.then(() => true), setTimeout(150, false)])).toBe(false);
      return "attached";
    });
    expect(checks).toBe(1);
    expect(review.attachment).toBe("attached");
    expect(review.entries.every((entry) => entry.status === "protected")).toBe(true);
    expect(await (await waiting.promise).exited).toEqual([0, null]);
  },
);

it.skipIf(!supported)("refuses revoked, stale and reattached offline evidence", async () => {
  await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-offline-target-"));
  const fixture = await homeFixture(dir.path);
  const unexpected = async () => {
    throw new Error("Unexpected engine access");
  };
  let attempted = false;
  const denied = await fixture.preflight(
    async () => {
      attempted = true;
      return unexpected();
    },
    async () => ({ ...fixture.scope, membership: { ...fixture.scope.membership, role: "member" } }),
  );
  expect(denied.entries[0]?.reason).toBe("owner_required");
  expect(attempted).toBe(false);
  const stale = await fixture.preflight(unexpected, async () => ({
    ...fixture.scope,
    computer: { ...fixture.scope.computer, homeRevision: "stale" },
  }));
  expect(stale.entries[0]?.reason).toBe("owner_required");
  await fixture.store.withRevisionWrite(fixture.homeKey, (_, publish) => publish());
  expect((await fixture.preflight(unexpected)).entries[0]?.reason).toBe("activity_unconfirmed");

  const current = await homeFixture(dir.path, "current");
  const attached = await current.preflight(async () => "attached");
  expect(attached.attachment).toBe("attached");
  expect(attached.entries.every((entry) => entry.status === "protected")).toBe(true);
  let scopes = 0;
  const revoked = await current.preflight(
    async () => "attached",
    async () => ({
      ...current.scope,
      membership: { ...current.scope.membership, role: ++scopes === 1 ? "owner" : "member" },
    }),
  );
  expect(revoked.entries[0]?.reason).toBe("owner_required");
});

it.skipIf(!supported)(
  "discards a matching bind if the exact revision changes during observation",
  async () => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-offline-stale-"));
    const fixture = await homeFixture(dir.path);
    const result = await fixture.preflight(async (home) => {
      await writeFile(homeRevisionPath(home), "changed outside the store");
      return "attached";
    });
    expect(result.attachment).toBe("not_checked");
    expect(result.entries.every((entry) => entry.status === "protected")).toBe(true);
  },
);

it
  .skipIf(!supported)
  .each(["detached", "no_matching_mount", { generation: "stale", home: "/wrong" }])(
  "keeps every cache protected for an unsupported engine value (%j)",
  async (observation) => {
    await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-offline-proof-"));
    const fixture = await homeFixture(dir.path);
    const result = await fixture.preflight(async () => observation as "unconfirmed");
    expect(result.attachment).toBe("unconfirmed");
    expect(result.entries.every((entry) => entry.status === "protected")).toBe(true);
  },
);

it.skipIf(!supported)("releases a cancelled offline check before the engine returns", async () => {
  await using dir = await mkdtempDisposable(path.join(tmpdir(), "rakazo-offline-interrupt-"));
  const fixture = await homeFixture(dir.path);
  const started = deferred<void>();
  const finish = deferred<"attached">();
  const abort = new AbortController();
  const result = fixture.preflight(
    async () => {
      started.resolve();
      return finish.promise;
    },
    undefined,
    abort.signal,
  );
  const rejected = expect(result).rejects.toThrow();
  await started.promise;
  const waiting = writer(dir.path, fixture.homeKey, "publish");
  abort.abort();
  try {
    expect(await waiting.exited).toEqual([0, null]);
  } finally {
    finish.resolve("attached");
    await rejected;
  }
});
