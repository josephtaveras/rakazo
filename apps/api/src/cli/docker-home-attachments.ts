import { execFile } from "node:child_process";
import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const inspectFormat =
  '{{.Id}}{{range .Mounts}}{{printf "\\t"}}{{json .Type}}{{if eq .Type "bind"}}{{printf "\\t"}}{{json .Source}}{{end}}{{end}}';
const listAll = ["container", "ls", "--all", "--no-trunc", "--quiet"];
type ReadDocker = (args: string[], signal: AbortSignal) => Promise<string>;

function lines(output: string) {
  return output.trim() ? output.trim().split("\n") : [];
}

function contains(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function overlaps(a: string, b: string) {
  return contains(a, b) || contains(b, a);
}

async function inodeTrail(entry: string, signal: AbortSignal) {
  const result: string[] = [];
  for (let current = entry; ; current = path.dirname(current)) {
    signal.throwIfAborted();
    const { dev, ino } = await stat(current, { bigint: true });
    result.push(`${dev}:${ino}`);
    if (path.dirname(current) === current) return result;
  }
}

async function engineSnapshot(read: ReadDocker, signal: AbortSignal) {
  const ids = lines(await read(listAll, signal)).sort();
  if (
    ids.length > 256 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^[0-9a-f]{64}$/.test(id))
  )
    throw new Error("Unsupported engine inventory");
  const mounts = ids.length
    ? lines(await read(["container", "inspect", "--format", inspectFormat, ...ids], signal)).sort()
    : [];
  if (mounts.length !== ids.length || mounts.some((row, i) => row.split("\t", 1)[0] !== ids[i]))
    throw new Error("Incomplete engine inventory");
  return mounts;
}

/** Inspect every container ID, including created, restarting and stopped containers. */
export async function checkDockerHomeAttachment(
  home: string,
  signal: AbortSignal,
  read: ReadDocker,
): Promise<"no_matching_mount" | "attached" | "unconfirmed"> {
  try {
    if ((await realpath(home)) !== home || !(await lstat(home)).isDirectory()) return "unconfirmed";
    const before = await engineSnapshot(read, signal);
    const [homeInode, ...homeParents] = await inodeTrail(home, signal);
    if (!homeInode) return "unconfirmed";
    let unknown = false;
    for (const row of before) {
      const [, ...mounts] = row.split("\t");
      for (let i = 0; i < mounts.length; i++) {
        signal.throwIfAborted();
        const type: unknown = JSON.parse(mounts[i]!);
        if (type === "tmpfs") continue;
        if (type !== "bind") {
          unknown = true;
          continue;
        }
        const source: unknown = JSON.parse(mounts[++i]!);
        if (typeof source !== "string" || !path.isAbsolute(source)) return "unconfirmed";
        if (overlaps(home, source)) return "attached";
        try {
          const canonical = await realpath(source);
          if (overlaps(home, canonical)) return "attached";
          const [inode, ...parents] = await inodeTrail(canonical, signal);
          if (!inode) return "unconfirmed";
          if (inode === homeInode || homeParents.includes(inode) || parents.includes(homeInode))
            return "attached";
          if (!(await lstat(canonical)).isDirectory()) unknown = true;
        } catch {
          // A path in a VM may not exist on this host. Still look for other known matches.
          signal.throwIfAborted();
          unknown = true;
        }
      }
    }
    if (unknown) return "unconfirmed";
    const after = await engineSnapshot(read, signal);
    signal.throwIfAborted();
    return before.length === after.length && before.every((row, i) => row === after[i])
      ? "no_matching_mount"
      : "unconfirmed";
  } catch {
    signal.throwIfAborted();
    return "unconfirmed";
  }
}

export async function localDockerHomeReader(socket: string) {
  if (!["darwin", "linux"].includes(process.platform) || !path.isAbsolute(socket))
    throw new Error("Unsupported engine");
  const address = await realpath(socket);
  const initial = await lstat(address, { bigint: true });
  if (
    /%|\?|#/.test(address) ||
    [...address].some((c) => c.charCodeAt(0) <= 32) ||
    !initial.isSocket()
  )
    throw new Error("Unsupported engine");
  const read: ReadDocker = async (args, signal) => {
    const current = await lstat(address, { bigint: true });
    if (!current.isSocket() || current.dev !== initial.dev || current.ino !== initial.ino)
      throw new Error("Engine changed");
    const { stdout } = await exec(
      "docker",
      ["--config", "/dev/null", "--host", `unix://${address}`, ...args],
      {
        env: { PATH: process.env.PATH, LC_ALL: "C" },
        signal,
        timeout: 3_000,
        maxBuffer: 512 * 1024,
      },
    );
    return stdout;
  };
  return async (home: string, signal: AbortSignal) => {
    const observed = await checkDockerHomeAttachment(home, signal, read);
    // The socket could proxy a VM or another mount namespace. Positive matches
    // protect the home, while a negative search cannot establish detachment.
    return observed === "attached" ? "attached" : "unconfirmed";
  };
}
