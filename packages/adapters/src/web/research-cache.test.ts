import { deferred } from "@rakazo/core/test-async";
import { expect, it, vi } from "vitest";
import { FakeWebProvider } from "../providers/web/fake/fake-web.js";
import { researchCache } from "./research-cache.js";

const ctx = {
  spaceId: "s",
  userId: "u",
  botId: "b",
  operationId: "o",
  traceId: "t",
  signal: new AbortController().signal,
};
const query = { query: "synthetic", maxResults: 3 };
const hit = { title: "source", url: "https://source.example/", snippet: "fact" };

it("shares a pending search across sibling runs, with independent cancellation and copies", async () => {
  const web = new FakeWebProvider();
  const result = deferred<(typeof hit)[]>();
  const search = vi.spyOn(web, "search").mockReturnValue(result.promise);
  let now = 0;
  const scoped = researchCache(web, () => now);
  const controller = new AbortController();
  const a = scoped("task").search(query, { ...ctx, runId: "a", signal: controller.signal });
  const b = scoped("task").search(query, { ...ctx, runId: "b" });
  controller.abort();
  await expect(a).rejects.toThrow();
  expect(search.mock.calls[0]![1].signal.aborted).toBe(false);
  result.resolve([hit]);
  (await b)[0]!.title = "changed";
  expect(await scoped("task").search(query, ctx)).toEqual([hit]);
  expect(search).toHaveBeenCalledTimes(1);
  await scoped("other").search(query, ctx);
  await scoped("task").search(query, { ...ctx, userId: "other" });
  await scoped("task").search(query, { ...ctx, spaceId: "other" });
  await scoped("task").search(query, { ...ctx, botId: "other" });
  await scoped("task").search({ ...query, maxResults: 4 }, ctx);
  now = 60001;
  await scoped("task").search(query, ctx);
  expect(search).toHaveBeenCalledTimes(7);
});

it("keeps page windows distinct and drops errors, empty searches and images", async () => {
  const web = new FakeWebProvider();
  const fetch = vi.spyOn(web, "fetch").mockRejectedValueOnce(new Error("offline"));
  const search = vi.spyOn(web, "search");
  const cached = researchCache(web)("task");
  await expect(cached.fetch({ url: hit.url }, ctx)).rejects.toThrow("offline");
  await cached.fetch({ url: hit.url }, ctx);
  await cached.fetch({ url: hit.url }, ctx);
  await cached.fetch({ url: hit.url, offset: 4 }, ctx);
  expect(fetch).toHaveBeenCalledTimes(3);
  const image = { url: "https://source.example/image" };
  web.images[image.url] = new Uint8Array([1]);
  for (let i = 0; i < 2; i++) {
    await cached.search(query, ctx);
    await cached.fetch(image, ctx);
  }
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(search).toHaveBeenCalledTimes(2);
});
