import { X509Certificate } from "node:crypto";
import { constants, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";

export const ENHANCED_NAME = "Rakazo Enhanced";
export const ENHANCED_APP_ID = "dev.rakazo.enhanced.desktop";
export const ENHANCED_DB = "rakazo_enhanced";
export const ENHANCED_DB_ROLE = "rakazo_enhanced_app";
export const ENHANCED_DB_SOCKET = ".s.PGSQL.5432";
export const ENHANCED_CLIENT_HEADER = "x-rakazo-enhanced-client";

export interface EnhancedBuildPin {
  revision: string;
  sha256: string;
  size: number;
}

export function enhancedRoot() {
  return path.join(userInfo().homedir, "Library", "Application Support", ENHANCED_NAME);
}

export function enhancedDirectory(directory: string, create = false) {
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || !isPrivate(info) || realpathSync(directory) !== directory)
    throw new Error("Rakazo Enhanced requires a private, unlinked directory.");
  return directory;
}

function isPrivate(info: { uid: number; mode: number }) {
  return info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
}

export async function readEnhancedFile(directory: string, name: string, limit = 8192) {
  enhancedDirectory(directory);
  if (!name || path.basename(name) !== name || name === "." || name === "..")
    throw new Error("Rakazo Enhanced configuration path is invalid.");
  const file = path.join(directory, name);
  const before = await lstat(file);
  if (!before.isFile() || !isPrivate(before) || before.nlink !== 1 || before.size > limit)
    throw new Error("Rakazo Enhanced configuration is unsafe.");
  await using handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const after = await handle.stat();
  if (after.ino !== before.ino || after.dev !== before.dev)
    throw new Error("Rakazo Enhanced configuration changed.");
  const bytes = Buffer.alloc(limit + 1);
  const { bytesRead } = await handle.read(bytes);
  if (bytesRead !== before.size) throw new Error("Rakazo Enhanced configuration changed.");
  return bytes.subarray(0, bytesRead).toString("utf8");
}

export function isEnhancedSecret(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export async function readEnhancedEndpoint(root: string) {
  const { port, token, clientSecret } = JSON.parse(await readEnhancedFile(root, "endpoint.json"));
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !isEnhancedSecret(token) ||
    !isEnhancedSecret(clientSecret) ||
    clientSecret === token
  )
    throw new Error("Rakazo Enhanced endpoint is invalid.");
  const pem = await readEnhancedFile(root, "server.pem");
  const certificate = new X509Certificate(pem);
  if (
    !certificate.checkIP("127.0.0.1") ||
    !enhancedCertificateMatches(pem, certificate.fingerprint256)
  )
    throw new Error("Rakazo Enhanced requires a current loopback certificate.");
  return {
    port: port as number,
    origin: `https://127.0.0.1:${port}`,
    token,
    clientSecret,
    pem,
    fingerprint: certificate.fingerprint256,
  };
}

export function enhancedCertificateMatches(pem: string, fingerprint: string, now = Date.now()) {
  try {
    const certificate = new X509Certificate(pem);
    return (
      certificate.fingerprint256 === fingerprint &&
      now >= certificate.validFromDate.getTime() &&
      now <= certificate.validToDate.getTime()
    );
  } catch {
    return false;
  }
}
