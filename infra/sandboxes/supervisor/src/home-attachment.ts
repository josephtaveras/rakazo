import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { withLocalHomeAttach } from "@rakazo/core/node/local-home-lock";
import type Docker from "dockerode";
import { dataDir } from "./context.js";
import { assertBotHomePath } from "./identity.js";
import { withBotLifecycleLock } from "./locks.js";

export class HomeAttachRefused extends Error {}

async function entry(file: string) {
  try {
    return await lstat(file, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function canonicalHome(root: string, key: string, home: string) {
  assertBotHomePath(home, key, root);
  const expected = path.join(await realpath(root), "homes", key);
  if ((await realpath(path.dirname(home))) !== path.dirname(expected))
    throw new HomeAttachRefused("Computer home path is ambiguous");
  const info = await entry(home);
  if (info && (!info.isDirectory() || (await realpath(home)) !== expected))
    throw new HomeAttachRefused("Computer home path is ambiguous");
  return expected;
}

export async function withManagedHomeAttach<T>(
  key: string,
  requested: string,
  signal: AbortSignal,
  work: () => Promise<T>,
  root = dataDir,
) {
  return withBotLifecycleLock(key, async () => {
    signal.throwIfAborted();
    const home = await canonicalHome(root, key, requested);
    const result = await withLocalHomeAttach(home, async () => {
      signal.throwIfAborted();
      if ((await canonicalHome(root, key, requested)) !== home)
        throw new HomeAttachRefused("Computer home path changed");
      return await work();
    });
    if (!result) throw new HomeAttachRefused("Computer home is busy or its lock is unavailable");
    return result.value;
  });
}

export async function bindHomeMatches(
  info: Pick<Docker.ContainerInspectInfo, "Mounts">,
  home: string,
) {
  const mounts = info.Mounts?.filter((mount) => mount.Destination === "/home/rakazo");
  const bind = mounts?.[0];
  if (mounts?.length !== 1 || bind?.Type !== "bind" || !path.isAbsolute(bind.Source)) return false;
  if (bind.Source === home) return true;
  try {
    return (await realpath(bind.Source)) === (await realpath(home));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
