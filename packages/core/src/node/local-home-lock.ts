import { constants } from "node:fs";
import { lstat, mkdir, open, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import type { LibraryHandle } from "koffi";
import koffi from "koffi";
import { pollUntil } from "../primitives/retry.js";

const supported = process.platform === "darwin" || process.platform === "linux";
export const HOME_REVIEW_TIMEOUT_MS = 15_000;
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const LOCK_SH = 1;
const LOCK_EX = 2;
const LOCK_NB = 4;
let flock: ReturnType<LibraryHandle["func"]> | undefined;

export function previousHomePath(home: string) {
  return `${home}.previous`;
}

export function homeRevisionPath(home: string) {
  return path.join(
    path.dirname(path.dirname(home)),
    "home-revisions",
    `${path.basename(home)}.txt`,
  );
}

function tryLock(fd: number, mode: number) {
  flock ??= koffi
    .load(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : null)
    .func("int flock(int fd, int operation)");
  if (flock(fd, mode | LOCK_NB) === 0) return true;
  const errno = koffi.errno();
  if (errno === koffi.os.errno.EWOULDBLOCK || errno === koffi.os.errno.EINTR) return false;
  throw new Error("Cannot lock the local home");
}

async function openAnchor(home: string, create: boolean) {
  const configuredRoot = path.dirname(path.dirname(home));
  if (create) await mkdir(configuredRoot, { recursive: true });
  const directory = path.join(await realpath(configuredRoot), "home-locks");
  if (create) await mkdir(directory, { recursive: true });
  await using parent = await open(directory, directoryFlags);
  if ((await posixHandlePath(parent.fd)) !== directory) throw new Error("Local home lock moved");
  const key = path.basename(home);
  if (create)
    await mkdirInPosixDirectory(parent.fd, key).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  const entry = path.join(directory, key);
  // A commit can replace the home and its revision marker. The empty lock directory
  // is never replaced by the store, and contains no process state to recover.
  const handle = await open(entry, directoryFlags);
  try {
    const { dev, ino } = await handle.stat({ bigint: true });
    return {
      handle,
      dev,
      ino,
      async isCurrent() {
        const current = await lstat(entry, { bigint: true });
        return (
          current.isDirectory() &&
          current.dev === dev &&
          current.ino === ino &&
          (await posixHandlePath(handle.fd)) === entry
        );
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

let getPath: ReturnType<LibraryHandle["func"]> | undefined;
let mkdirAt: ReturnType<LibraryHandle["func"]> | undefined;

export async function posixHandlePath(fd: number) {
  if (process.platform === "linux") return readlink(`/proc/self/fd/${fd}`);
  if (process.platform !== "darwin") throw new Error("Unsupported local home handle");
  getPath ??= koffi.load("/usr/lib/libSystem.B.dylib").func("int fcntl(int fd, int cmd, ...)");
  const buffer = Buffer.alloc(1024); // Darwin MAXPATHLEN
  const result = getPath(fd, 50 /* F_GETPATH */, "void *", buffer);
  const end = buffer.indexOf(0);
  if (result !== 0 || end <= 0) throw new Error("Cannot resolve the opened home file");
  return buffer.toString("utf8", 0, end);
}

export async function mkdirInPosixDirectory(parentFd: number, name: string) {
  if (!name || name === "." || name === ".." || path.basename(name) !== name || name.includes("\0"))
    throw new Error("Invalid home directory name");
  if (process.platform === "linux") return mkdir(`/proc/self/fd/${parentFd}/${name}`);
  if (process.platform !== "darwin") throw new Error("Unsupported local home directory");
  mkdirAt ??= koffi
    .load("/usr/lib/libSystem.B.dylib")
    .func("int mkdirat(int, const char *, uint16_t)");
  if (mkdirAt(parentFd, name, 0o777) !== 0 && koffi.errno() !== koffi.os.errno.EEXIST)
    throw new Error("Cannot create home directory");
}

export async function tryHomeReviewLock(home: string) {
  if (!supported) return "unsupported_scope";
  const anchor = await openAnchor(home, false).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!anchor) return "unsupported_scope";
  try {
    if (tryLock(anchor.handle.fd, LOCK_EX) && (await anchor.isCurrent())) return anchor;
  } catch (error) {
    await anchor.handle.close();
    throw error;
  }
  await anchor.handle.close();
  return "activity_unconfirmed";
}

export async function withLocalHomeWriter<T>(home: string, work: () => Promise<T>): Promise<T> {
  if (!supported) return work();
  const anchor = await openAnchor(home, true);
  await using handle = anchor.handle;
  // A review is bounded and only delays writers of this home. Nonblocking flock
  // keeps the filesystem thread pool available to the reader holding the lock.
  await pollUntil(() => tryLock(handle.fd, LOCK_SH), {
    waitingFor: "the local home review to finish",
    timeoutMs: HOME_REVIEW_TIMEOUT_MS + 1_000,
    intervalMs: 50,
  });
  if (!(await anchor.isCurrent())) throw new Error("Local home lock moved");
  return await work();
}

/** Starts and attaches cannot enter while an exclusive callback owns this home. */
export async function withLocalHomeAttach<T>(home: string, work: () => Promise<T>) {
  // Exclusive maintenance cannot acquire a lock on these platforms.
  if (!supported) return { value: await work() };
  // The storage process establishes the anchor with its own filesystem identity.
  const anchor = await openAnchor(home, false).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!anchor) return undefined;
  await using handle = anchor.handle;
  if (!tryLock(handle.fd, LOCK_SH)) return undefined;
  if (!(await anchor.isCurrent())) throw new Error("Local home lock moved");
  return { value: await work() };
}
