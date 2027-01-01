import path from "node:path";
import {
  ENHANCED_CLIENT_HEADER,
  ENHANCED_NAME,
  enhancedCertificateMatches,
  enhancedDirectory,
  enhancedRoot,
  readEnhancedEndpoint,
} from "@rakazo/core/node/enhanced-local";
import { app, BrowserWindow, dialog, session } from "electron";
import { isEnhancedOrigin, proveEnhancedBackend } from "./backend-proof.js";

declare const ENHANCED_BUILD_IDENTITY: string;
let enhancedWindow: BrowserWindow | undefined;

async function openEnhanced() {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !app.isPackaged)
    throw new Error("Rakazo Enhanced requires its Apple silicon Mac package.");
  if (app.isReady())
    throw new Error("Rakazo Enhanced profile must be selected before Electron is ready.");
  const root = enhancedDirectory(enhancedRoot());
  app.setName(ENHANCED_NAME);
  app.setPath("userData", enhancedDirectory(path.join(root, "profile"), true));
  app.setPath("sessionData", enhancedDirectory(path.join(root, "session"), true));
  app.setPath("crashDumps", enhancedDirectory(path.join(root, "crash"), true));
  if (!app.requestSingleInstanceLock()) return app.quit();

  const endpoint = await readEnhancedEndpoint(root);
  if (!(await proveEnhancedBackend(endpoint, ENHANCED_BUILD_IDENTITY)))
    throw new Error("Start the matching private Rakazo Enhanced backend and reopen the app.");
  await app.whenReady();

  const isolated = session.defaultSession;
  await isolated.setProxy({ mode: "direct" });
  isolated.setCertificateVerifyProc(({ hostname, certificate }, done) => {
    done(
      hostname === "127.0.0.1" && enhancedCertificateMatches(certificate.data, endpoint.fingerprint)
        ? 0
        : -2,
    );
  });
  isolated.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  isolated.setPermissionCheckHandler(() => false);
  const local = (url: string) => isEnhancedOrigin(url, endpoint.origin);
  isolated.webRequest.onBeforeRequest((request, done) => done({ cancel: !local(request.url) }));
  isolated.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, done) => {
    if (!local(url)) return done({ cancel: true });
    const headers = Object.fromEntries(
      Object.entries(requestHeaders).filter(
        ([header]) => header.toLowerCase() !== ENHANCED_CLIENT_HEADER,
      ),
    );
    done({ requestHeaders: { ...headers, [ENHANCED_CLIENT_HEADER]: endpoint.clientSecret } });
  });

  const window = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  enhancedWindow = window;
  window.once("closed", () => {
    if (enhancedWindow === window) enhancedWindow = undefined;
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!local(url)) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (!local(url)) event.preventDefault();
  });
  await window.loadURL(endpoint.origin);
  window.show();
}

app.on("window-all-closed", () => app.quit());
// Complete entry evaluation so Electron can emit ready.
void openEnhanced().catch(() => {
  dialog.showErrorBox(ENHANCED_NAME, "Start the matching private backend and reopen the app.");
  app.quit();
});
