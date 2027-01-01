import { deadlineSignal } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { browserCachePreferences, isLockTimeout, runAsTenant } from "@rakazo/db";
import type { LocalAgentHomeStore } from "./home.js";
import type { BrowserCacheScope, ObserveHomeAttachment } from "./home-browser-cache.js";
import { observeLocalHomeAttachment, readOwnedBrowserCacheScope } from "./home-browser-cache.js";
import { homeCacheLock } from "./home-cache-lock.js";
import { localHomeDirectory } from "./home-inventory.js";
import { HOME_REVIEW_TIMEOUT_MS } from "./home-review-lock.js";

type Target = {
  spaceId: string;
  userId: string;
  botId: string;
  computerId: string;
  homeRevision: string;
  preferencesRevision: string | null;
};

function matchesTarget(scope: BrowserCacheScope | null, target: Target) {
  return (
    scope?.bot.id === target.botId &&
    scope.computer.id === target.computerId &&
    scope.computer.homeRevision === target.homeRevision &&
    scope.computer.kind === "docker"
  );
}

/** The only scope callback used by the operator holds the selected database rows. */
export function observeOwnedDockerHome(
  store: LocalAgentHomeStore,
  target: Target,
  signal: AbortSignal,
  readScope: () => Promise<BrowserCacheScope | null>,
  observe: ObserveHomeAttachment,
) {
  return observeLocalHomeAttachment(
    async (key) => (!store.isWriting(key) ? localHomeDirectory(store, key) : undefined),
    { ...target, signal },
    async () => {
      const scope = await readScope();
      return matchesTarget(scope, target) ? scope : null;
    },
    observe,
  );
}

/** Owner-scoped operator preflight. The transaction holds locks and never writes rows. */
export function preflightLocalDockerHome(
  db: PrismaClient,
  store: LocalAgentHomeStore,
  target: Target,
  parentSignal: AbortSignal,
  observe: ObserveHomeAttachment,
) {
  const signal = deadlineSignal(HOME_REVIEW_TIMEOUT_MS, parentSignal);
  signal.throwIfAborted();
  const { spaceId, userId, botId, computerId } = target;
  return runAsTenant({ spaceId, userId }, () =>
    db.$transaction(
      async (tx) => {
        const readScope = () => readOwnedBrowserCacheScope(tx, { spaceId, userId }, botId);
        const initial = await readScope();
        if (!initial || !matchesTarget(initial, target) || store.describe().id !== "local-fs")
          return { status: "target_refused" } as const;
        signal.throwIfAborted();

        const key = initial.computer.homeKey;
        const [cache] = await tx.$queryRaw<Array<{ acquired: boolean }>>(homeCacheLock(key));
        if (!cache?.acquired) return { status: "busy" } as const;
        // The boot compare-and-swap, restore claims and Team Computer switch all
        // update the Computer row. NOWAIT avoids waiting behind another owner of it.
        const computers = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM computers WHERE id = ${computerId} AND "homeKey" = ${key}
        AND "spaceId" = ${spaceId} AND "userId" = ${userId} FOR UPDATE NOWAIT
    `;
        const bots = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM bots WHERE id = ${botId} AND "computerId" = ${computerId}
        AND "spaceId" = ${spaceId} AND "userId" = ${userId} FOR SHARE NOWAIT
    `;
        const memberships = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM space_members WHERE id = ${initial.membership.id}
        AND "spaceId" = ${spaceId} AND "userId" = ${userId} FOR SHARE NOWAIT
    `;
        if (!computers.length || !bots.length || !memberships.length)
          return { status: "target_refused" } as const;
        await browserCachePreferences(tx, { spaceId, userId }, target.preferencesRevision);
        signal.throwIfAborted();
        const review = await observeOwnedDockerHome(
          store,
          target,
          signal,
          async () => {
            const scope = await readScope();
            return scope?.membership.id === initial.membership.id ? scope : null;
          },
          observe,
        );
        signal.throwIfAborted();
        return { status: "preflight_only", ...review } as const;
      },
      { maxWait: 1_000, timeout: HOME_REVIEW_TIMEOUT_MS },
    ),
  ).catch((error: unknown) => {
    signal.throwIfAborted();
    if (isLockTimeout(error)) return { status: "busy" } as const;
    throw error;
  });
}
