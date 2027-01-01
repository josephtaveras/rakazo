import assert from "node:assert/strict";
import { createServer } from "node:https";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { enhancedApiConfig, openEnhancedApi } from "@rakazo/api/enhanced-api";
import { requireEnhancedClient } from "@rakazo/api/enhanced-request";
import {
  enhancedRoot,
  readEnhancedEndpoint,
  readEnhancedFile,
} from "@rakazo/core/node/enhanced-local";
import { createWebServer } from "./web-server.js";

declare const ENHANCED_SERVER_REVISION: string;

if (pathToFileURL(process.argv[1] ?? "").href === import.meta.url) {
  try {
    const [, , revision, digest] = process.argv;
    assert(process.platform === "darwin" && process.arch === "arm64");
    assert(/^[a-f0-9]{40}$/.test(revision ?? "") && revision === ENHANCED_SERVER_REVISION);
    assert(/^[a-f0-9]{64}$/.test(digest ?? ""));

    const root = enhancedRoot();
    const endpoint = await readEnhancedEndpoint(root);
    const key = await readEnhancedFile(root, "server-key.pem");
    const env = await enhancedApiConfig(root, endpoint);
    const { request, stop } = await openEnhancedApi(env);
    const webRoot = path.resolve(import.meta.dirname, "../../web");
    const server = createWebServer(
      webRoot,
      {
        ...env,
        RAKAZO_HOST: "127.0.0.1",
        API_PROXY_TARGET: endpoint.origin,
        RAKAZO_DESKTOP_STACK_TOKEN: endpoint.token,
        RAKAZO_IMAGE_TAG: `${revision}.${digest}`,
      },
      {
        api: request,
        server: (listener) =>
          createServer(
            { cert: endpoint.pem, key },
            requireEnhancedClient(endpoint.clientSecret, listener),
          ),
      },
    );
    const close = () => {
      server.close();
      server.closeAllConnections();
      void stop().finally(() => process.exit());
    };
    server.on("error", () => {
      process.exitCode = 1;
      close();
    });
    for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, close);
    server.listen(endpoint.port, "127.0.0.1");
  } catch {
    process.stderr.write("Rakazo Enhanced could not start its private backend.\n");
    process.exitCode = 1;
    process.exit();
  }
}
