import { mkdir, mkdtempDisposable, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { tryHomeReviewLock, withLocalHomeWriter } from "@rakazo/core/node/local-home-lock";
import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it } from "vitest";
import { bindHomeMatches, withManagedHomeAttach } from "./home-attachment.js";

const supported = process.platform === "darwin" || process.platform === "linux";
const signal = new AbortController().signal;

function bind(Source: string) {
  return {
    Source,
    Destination: "/home/rakazo",
    Type: "bind" as const,
    Mode: "",
    RW: true,
    Propagation: "rprivate",
  };
}

async function makeHome(root: string, key: string) {
  const home = path.join(root, "homes", key);
  await withLocalHomeWriter(home, () => mkdir(home, { recursive: true }));
  return home;
}

describe.skipIf(!supported)("supervisor home attachment", () => {
  it("keeps a cancelled in-flight attachment behind the home lock until it settles", async () => {
    await using temp = await mkdtempDisposable(path.join(tmpdir(), "rakazo-supervisor-attach-"));
    const root = await realpath(temp.path);
    const home = await makeHome(root, "target");
    const other = await makeHome(root, "other");
    const entered = deferred<void>();
    const finish = deferred<void>();
    const cancel = new AbortController();
    const attach = withManagedHomeAttach(
      "target",
      home,
      cancel.signal,
      async () => {
        entered.resolve();
        await finish.promise;
      },
      root,
    );
    try {
      await Promise.race([entered.promise, attach]);
      cancel.abort();
      await expect(tryHomeReviewLock(home)).resolves.toBe("activity_unconfirmed");
      const unrelated = await tryHomeReviewLock(other);
      if (typeof unrelated === "string") throw new Error("Unrelated home is unavailable");
      await unrelated.handle.close();
    } finally {
      finish.resolve();
      await attach;
    }
    const released = await tryHomeReviewLock(home);
    if (typeof released === "string") throw new Error("Attachment lock was left behind");
    await released.handle.close();
  });

  it("preserves legacy bind resume after storage prepares its anchor and checks equivalent aliases", async () => {
    await using temp = await mkdtempDisposable(path.join(tmpdir(), "rakazo-supervisor-legacy-"));
    const root = await realpath(temp.path);
    const legacy = path.join(root, "homes", "legacy");
    await mkdir(legacy, { recursive: true });
    await expect(withManagedHomeAttach("legacy", legacy, signal, unexpected, root)).rejects.toThrow(
      "lock is unavailable",
    );
    await makeHome(root, "legacy");
    const other = await makeHome(root, "other");
    const alias = path.join(root, "alias");
    await symlink(legacy, alias, "dir");
    await expect(
      withManagedHomeAttach(
        "legacy",
        legacy,
        signal,
        () => bindHomeMatches({ Mounts: [bind(alias)] }, legacy),
        root,
      ),
    ).resolves.toBe(true);
    await expect(bindHomeMatches({ Mounts: [bind(other)] }, legacy)).resolves.toBe(false);
    await symlink(legacy, path.join(root, "homes", "cross-home"), "dir");
    await expect(
      withManagedHomeAttach(
        "cross-home",
        path.join(root, "homes", "cross-home"),
        signal,
        unexpected,
        root,
      ),
    ).rejects.toThrow("ambiguous");
  });
});

async function unexpected(): Promise<never> {
  throw new Error("Unexpected attach callback");
}
