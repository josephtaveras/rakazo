# Rakazo Enhanced for Apple silicon

Rakazo Enhanced is a separate, opt-in Mac app with manual updates.
Its product name is Rakazo Enhanced and its bundle ID is `dev.rakazo.enhanced.desktop`.
The normal Rakazo desktop build retains its existing startup path.

The Enhanced app prepares its user data, session and crash paths under `~/Library/Application Support/Rakazo Enhanced` before Electron is ready.
It uses its own entrypoint, hardened renderer settings and a direct, origin-restricted session.
There is no shared protocol registration, updater feed, Docker selection, native helper, hosted fallback or import path in that entrypoint.

## Build and stage

Run these from the repository root on an Apple silicon Mac with Node 24+, pnpm and locally available pinned dependencies.
Choose a private staging directory outside the checkout.
Use a clean, reviewed commit for package staging.

```sh
pnpm db:generate
node scripts/build-server-bundle.mjs "$PRIVATE_BACKEND_OUTPUT" --enhanced
node --conditions=development apps/desktop/scripts/enhanced-package.ts "$PRIVATE_BACKEND_OUTPUT" "$PRIVATE_STAGING_PARENT"
```

The backend build rebuilds the web output from source and includes the Enhanced API and web entrypoint.
A dirty checkout can build for static checks with an empty revision, which the launcher and staging command reject.
The staging command checks the clean revision, archive size and SHA-256, then writes a dedicated Electron Builder project and verified local resources.
It produces no app or installer.

For a separately authorized packaging step, use the existing Electron Builder from the workspace with the staged directory as `--projectDir`, a cached Electron distribution at the pinned version, `--mac dir --arm64 --publish never`, and the normal macOS hardened fuse settings.
Keep the stage private and inspect the emitted bundle ID, stock protocol and feed absence, and actual fuse wire before any installation.
Fuse application can require resetting an ad-hoc signature, so run this step only with signing and packaging approval.
Use the same reviewed pair for a manual replacement, and retain a verified backup before changing the database schema.

## Private backend boundary

The separately started backend comes from the matching local archive.
Use a trusted Node executable installed outside your home directory for `enhanced/launch-backend.mjs`.
The launcher verifies the pinned archive, extracts it into the Enhanced root, and runs the backend with macOS Seatbelt restricting it to loopback inbound traffic and the dedicated PostgreSQL socket.
It has no TCP egress, shared runtime selection or Docker access.
Start it only in a separately approved isolated rehearsal.

Provision a private root and `db` subdirectory owned by the current user with mode `0700`.
Use a separate, already initialized PostgreSQL cluster with its Unix socket at `db/.s.PGSQL.5432` and no TCP listener.
The database is `rakazo_enhanced` and the runtime login is `rakazo_enhanced_app`.
Give that login only the existing Rakazo runtime grants in this separate database.
The backend checks the database name, runtime login, Unix transport and restricted database role before API startup.
It does not bootstrap a database, run migrations, or use `DATABASE_URL` inherited from another process.

Place these files in the private root with mode `0600` and no symlinks:

- `endpoint.json` with a dedicated port between 1024 and 65535, an independently generated 64-character lowercase hex `token` for the stack proof, and a different 64-character `clientSecret`.
- `server.pem` and `server-key.pem` with a current private loopback TLS key pair. The certificate must identify `127.0.0.1` in its IP subject alternative name.
- `backend.json` with independently generated 64-character lowercase hex `databasePassword`, `authSecret` and `encryptionKey`.

Enhanced uses the existing private owner bootstrap before first launch, so public signups and the web first-account setup route are disabled.
During the authorized rehearsal, run `pnpm --filter @rakazo/api exec tsx src/cli/bootstrap-owner.ts` with the dedicated socket connection, the Enhanced auth and encryption settings, and privately supplied owner credentials.
Use `RAKAZO_ENV_FILE=none` and the same `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` as the Enhanced backend.
Start the paired backend from the packaged resources, then open Enhanced.
The desktop verifies the HTTPS certificate and a challenge that binds the backend to the exact commit and archive digest.
It attaches the client secret only to that pinned origin.
The backend admits only authenticated requests and the challenge endpoint, and strips the client header before web or API handling.
Sign in to the pre-provisioned local account through the Enhanced window.

## Initial limits

The backend selects the existing Apple Container provider through `SANDBOX_PROVIDER=local-vm`.
Managed computer execution is disabled, including the CLI and image defaults, saved provider selections and host computer routing.
The API and web share a listener for static assets, ordinary RPC, and realtime event streams such as notifications.
WebSocket upgrades for browser egress, voice and paired devices are disabled.
There is no separate worker process, automatic upgrade, fallback for unavailable services, or authorization to reuse the original installation's data.
