import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createWebServer } from "./web-server.js";

export { createWebServer } from "./web-server.js";

/** Node loads the entry by its real path, so an install reached through a symlink must match too. */
export function isEntrypoint(argv1: string | undefined, moduleUrl: string): boolean {
  return argv1 !== undefined && moduleUrl === pathToFileURL(realpathSync(argv1)).href;
}

if (isEntrypoint(process.argv[1], import.meta.url)) {
  const server = createWebServer(path.resolve(import.meta.dirname, ".."), process.env);
  const host = process.env.WEB_HOST || "127.0.0.1";
  const port = Number(process.env.WEB_PORT || 5173);
  server.listen(port, host, () => process.stdout.write(`Web listening on ${host}:${port}\n`));
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
