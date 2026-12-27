import type {
  AdapterContext,
  WebFetchResult,
  WebProvider,
  WebSearchHit,
} from "@rakazo/adapter-kit";
import { anySignal, withAbort } from "@rakazo/core";

const MAX_ENTRIES = 128;
const TTL_MS = 60_000;

// Only identical, already authorized public reads share work. Provider instances own
// their caches, so changing the configured provider cannot reuse an earlier answer.
export function researchCache(web: WebProvider, now = Date.now) {
  function requests<T>(retain: (value: T) => boolean) {
    const entries = new Map<
      string,
      { result: Promise<T>; expires: number; controller: AbortController; users: number }
    >();
    return async (key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>) => {
      signal.throwIfAborted();
      if (key.length > 8192) return load(signal);
      const time = now();
      for (const [id, item] of entries) if (item.expires <= time) entries.delete(id);
      let entry = entries.get(key);
      if (!entry) {
        if (entries.size >= MAX_ENTRIES) {
          const oldest = [...entries].find(([, value]) => value.users === 0);
          if (!oldest) return load(signal);
          entries.delete(oldest[0]);
        }
        const controller = new AbortController();
        const fresh = { controller, users: 0, expires: Infinity, result: load(controller.signal) };
        entries.set(key, fresh);
        fresh.result = fresh.result
          .then((value) => {
            fresh.expires =
              retain(value) && JSON.stringify(value).length <= 65536 ? now() + TTL_MS : 0;
            return value;
          })
          .finally(() => {
            if (fresh.expires === Infinity || !fresh.expires) {
              if (entries.get(key) === fresh) entries.delete(key);
            }
          });
        entry = fresh;
      }
      entry.users++;
      try {
        return structuredClone(await withAbort(entry.result, signal));
      } finally {
        if (--entry.users === 0 && entry.expires === Infinity) {
          if (entries.get(key) === entry) entries.delete(key);
          entry.controller.abort();
        }
      }
    };
  }
  const search = requests<WebSearchHit[]>((hits) => hits.length > 0);
  const fetch = requests<WebFetchResult>((page) => !page.image && Boolean(page.text));
  return (root: string): WebProvider => {
    const key = (ctx: AdapterContext, ...args: unknown[]) =>
      JSON.stringify([root, ctx.spaceId, ctx.userId, ctx.botId, ...args]);
    return {
      describe: () => web.describe(),
      search: (q, c) =>
        search(
          key(c, q.query, q.maxResults),
          q.signal ? anySignal([c.signal, q.signal]) : c.signal,
          (signal) => web.search({ ...q, signal }, { ...c, signal }),
        ),
      fetch: (q, c) =>
        fetch(
          key(c, q.url, q.offset, q.maxChars),
          q.signal ? anySignal([c.signal, q.signal]) : c.signal,
          (signal) => web.fetch({ ...q, signal }, { ...c, signal }),
        ),
    };
  };
}
