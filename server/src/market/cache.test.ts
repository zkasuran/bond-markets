import assert from "node:assert/strict";
import test from "node:test";
import { MarketCache, MAX_STALE_AGE_MS } from "./cache.js";
import { MarketError } from "./client.js";

const TTL = 100;
const fail = async () => { throw new MarketError("upstream"); };

test("cache refreshes at TTL and keeps the original asOf during an outage", async () => {
  let now = 0;
  const cache = new MarketCache<number>({ now: () => now });
  const fresh = await cache.get("a", TTL, async () => 42);
  now = TTL - 1;
  assert.deepEqual(await cache.get("a", TTL, fail), fresh);
  now = TTL;
  assert.deepEqual(await cache.get("a", TTL, fail), { ...fresh, stale: true });
  now = MAX_STALE_AGE_MS;
  assert.deepEqual(await cache.get("a", TTL, fail), { ...fresh, stale: true });
  now += 1;
  await assert.rejects(cache.get("a", TTL, fail), { code: "upstream" });
  assert.deepEqual(await cache.get("a", TTL, async () => 43), {
    value: 43, asOf: new Date(now).toISOString(), stale: false,
  });
});

test("a not-found response invalidates a previously cached entry", async () => {
  let now = 0;
  const cache = new MarketCache<number>({ now: () => now });
  await cache.get("a", TTL, async () => 42);
  now = TTL;
  await assert.rejects(cache.get("a", TTL, async () => { throw new MarketError("not_found"); }), { code: "not_found" });
  await assert.rejects(cache.get("a", TTL, fail), { code: "upstream" });
});

test("the cache evicts the least recently used entry", async () => {
  const cache = new MarketCache<string>({ maxEntries: 2, now: () => 0 });
  await cache.get("a", TTL, async () => "a");
  await cache.get("b", TTL, async () => "b");
  await cache.get("a", TTL, fail);
  await cache.get("c", TTL, async () => "c");
  assert.equal((await cache.get("a", TTL, fail)).value, "a");
  await assert.rejects(cache.get("b", TTL, fail), { code: "upstream" });
});

test("the pending-load cap still allows callers to join a request in flight", async () => {
  const cache = new MarketCache<number>({ maxPending: 1, now: () => 0 });
  const release = Promise.withResolvers<number>();
  const first = cache.get("a", TTL, () => release.promise);
  const second = cache.get("a", TTL, fail);
  try {
    await assert.rejects(cache.get("b", TTL, async () => 2), { code: "rate_limited" });
  } finally {
    release.resolve(1);
  }
  assert.deepEqual(await first, await second);
  assert.equal((await cache.get("b", TTL, async () => 2)).value, 2);
});
