import { rename } from "node:fs/promises";
import path from "node:path";
import { ClientError } from "@rakazo/core";
import { mkdirInPosixDirectory, posixHandlePath } from "@rakazo/core/node/local-home-lock";
import type { LibraryHandle } from "koffi";
import koffi from "koffi";
import {
  mkdirChildViaDirectoryFdWin32,
  pathFromWindowsHandle,
  renameIntoDirectoryWin32,
} from "../providers/computer/desktop/desktop-sandbox-win32-path.js";

type KoffiFunction = ReturnType<LibraryHandle["func"]>;

let getNodeHandle: KoffiFunction | undefined;

/** Resolve the opened object, never the pathname that was used to open it. */
export async function fileHandlePath(fd: number): Promise<string> {
  if (process.platform === "win32") {
    // Node descriptors belong to its own CRT. Looking them up in msvcrt.dll
    // can return an invalid or unrelated handle from a different descriptor table.
    getNodeHandle ??= koffi.load(null).func("intptr_t __cdecl uv_get_osfhandle(int fd)");
    return pathFromWindowsHandle(getNodeHandle(fd) as number | bigint);
  }
  return posixHandlePath(fd);
}

export class InvalidHomeFileError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Choose a regular file inside the workspace.");
  }
}

let renameAt: KoffiFunction | undefined;

function assertChildName(name: string) {
  if (!name || name === "." || name === ".." || path.basename(name) !== name || name.includes("\0"))
    throw new InvalidHomeFileError();
}

export async function mkdirInDirectory(parentFd: number, name: string) {
  assertChildName(name);
  if (process.platform === "win32") {
    mkdirChildViaDirectoryFdWin32(parentFd, name);
    return;
  }
  return mkdirInPosixDirectory(parentFd, name);
}

/** Install into the held directory even when its original name has been replaced. */
export async function renameIntoDirectory(staged: string, parentFd: number, name: string) {
  assertChildName(name);
  if (process.platform === "linux") return rename(staged, `/proc/self/fd/${parentFd}/${name}`);
  if (process.platform === "win32") return renameIntoDirectoryWin32(staged, parentFd, name);
  if (process.platform !== "darwin")
    throw new Error("Cannot securely install home files on this platform");
  renameAt ??= koffi
    .load("/usr/lib/libSystem.B.dylib")
    .func("int renameat(int, const char *, int, const char *)");
  const move = renameAt;
  const source = path.resolve(staged);
  await new Promise<void>((resolve, reject) => {
    move.async(-1, source, parentFd, name, (error: Error | null, result: number) => {
      if (error || result !== 0) reject(error ?? new Error("Cannot replace home file"));
      else resolve();
    });
  });
}
