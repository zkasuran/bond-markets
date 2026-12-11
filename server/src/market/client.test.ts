import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { inspect } from "node:util";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { CoingeckoClient, MarketError } from "./client.js";

const path = `/onchain/simple/networks/solana/token_price/${COINGECKO_MINTS.jup}`;
const baseUrl = "https://fixture.invalid/api/v3/";

test("the client uses the Pro URL and sends the key only in its header", async () => {
  const fake = createFakeCoingecko();
  const apiKey = randomUUID();
  const client = new CoingeckoClient({ apiKey, baseUrl: "", fetch: fake.fetch });
  await client.get(path, { include_market_cap: true });

  const [call] = fake.calls;
  assert.equal(call.url.origin, "https://pro-api.coingecko.com");
  assert.equal(call.url.pathname, `/api/v3${path}`);
  assert.equal(call.url.searchParams.get("include_market_cap"), "true");
  assert.ok(call.headers.get("x-cg-pro-api-key") === apiKey);
  assert.ok(!call.url.href.includes(apiKey));
  assert.equal(call.redirect, "manual");
});

test("429 and 503 retry with both forms of Retry-After", async () => {
  const fake = createFakeCoingecko();
  let now = Date.parse("2026-12-11T12:30:00Z");
  const waits: number[] = [];
  fake.failNext(429, { headers: { "retry-after": "2" } });
  fake.failNext(503, { headers: { "retry-after": new Date(now + 5_000).toUTCString() } });
  const client = new CoingeckoClient({
    apiKey: randomUUID(), baseUrl, fetch: fake.fetch, now: () => now,
    sleep: async (ms) => { waits.push(ms); now += ms; },
  });

  await client.get(path);
  assert.deepEqual(waits, [2_000, 3_000]);
  assert.deepEqual(fake.calls.map((call) => call.path), [path, path, path]);
  assert.equal(client.metrics.snapshot().day.restCalls, 3);
});

test("5xx backoff is exponential and stops after two retries", async () => {
  const fake = createFakeCoingecko();
  const waits: number[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) fake.failNext(500);
  const client = new CoingeckoClient({
    apiKey: randomUUID(), baseUrl, fetch: fake.fetch, sleep: async (ms) => { waits.push(ms); },
  });
  await assert.rejects(client.get(path), { code: "upstream" });
  assert.deepEqual(waits, [250, 500]);
  assert.equal(fake.calls.length, 3);
});

test("a long Retry-After never triggers an early retry", async () => {
  const fake = createFakeCoingecko();
  fake.failNext(429, { headers: { "retry-after": "90" } });
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl, fetch: fake.fetch });
  await assert.rejects(client.get(path), { code: "rate_limited" });
  assert.equal(fake.calls.length, 1);
});

test("a deadline aborts a fetch that never sends headers", { timeout: 5_000 }, async () => {
  let signal: AbortSignal | null | undefined;
  const client = new CoingeckoClient({
    apiKey: randomUUID(), baseUrl, timeoutMs: 50,
    fetch: async (_input, init) => {
      signal = init?.signal;
      return new Promise(() => {});
    },
  });
  await assert.rejects(client.get(path), { code: "timeout" });
  assert.equal(signal?.aborted, true);
});

test("a stalled body has the same deadline and is cancelled", { timeout: 5_000 }, async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode("{")); },
    cancel() { cancelled = true; },
  });
  const client = new CoingeckoClient({
    apiKey: randomUUID(), baseUrl, timeoutMs: 50, fetch: async () => new Response(body),
  });
  await assert.rejects(client.get(path), { code: "timeout" });
  assert.equal(cancelled, true);
});

test("oversized bodies and unset credentials fail closed", async () => {
  const fake = createFakeCoingecko({ respond: () => new Response(new Uint8Array(2 * 1024 * 1024 + 1)) });
  const unconfigured = new CoingeckoClient({ apiKey: "", baseUrl, fetch: fake.fetch });
  await assert.rejects(unconfigured.get(path), { code: "upstream" });
  assert.equal(fake.calls.length, 0);
  assert.equal(unconfigured.metrics.snapshot().day.restCalls, 0);
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl, fetch: fake.fetch });
  await assert.rejects(client.get(path), { code: "upstream" });
  assert.equal(fake.calls.length, 1);
});

test("errors discard echoed keys from upstream bodies and transport exceptions", async () => {
  const apiKey = randomUUID();
  const fake = createFakeCoingecko();
  fake.failNext(401, { body: apiKey });
  fake.failNext(404, { body: apiKey });
  fake.failNext(400, { body: apiKey });
  fake.failNext(302, { headers: { location: `https://different.invalid/${apiKey}` } });
  const client = new CoingeckoClient({ apiKey, baseUrl, fetch: fake.fetch });
  const check = (code: MarketError["code"]) => (error: unknown) => {
    assert.ok(error instanceof MarketError);
    assert.equal(error.code, code);
    assert.ok(!inspect(error).includes(apiKey));
    return true;
  };
  for (const code of ["upstream", "not_found", "bad_request", "upstream"] as const) {
    await assert.rejects(client.get(path), check(code));
  }
  assert.equal(fake.calls.length, 4);
  const broken = new CoingeckoClient({ apiKey, baseUrl, fetch: async () => { throw new Error(apiKey); } });
  await assert.rejects(broken.get(path), check("upstream"));
});

test("successful JSON containing an escaped copy of the key is rejected", async () => {
  const apiKey = randomUUID();
  const first = apiKey.charCodeAt(0).toString(16).padStart(4, "0");
  const payload = `{"value":"\\u${first}${apiKey.slice(1)}"}`;
  const client = new CoingeckoClient({ apiKey, baseUrl, fetch: async () => new Response(payload) });
  await assert.rejects(client.get(path), { code: "upstream" });
});

test("each upstream attempt spends from one rate budget", async (t) => {
  t.mock.method(Date, "now", () => 0);
  const fake = createFakeCoingecko();
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl, fetch: fake.fetch });
  const reads = await Promise.allSettled(Array.from({ length: 30 }, () => client.get(path)));
  assert.equal(fake.calls.length, 12);
  assert.equal(client.metrics.snapshot().month.restCalls, 12);
  const denied = reads.filter((read) => read.status === "rejected");
  assert.equal(denied.length, 18);
  assert.ok(denied.every((read) => read.reason instanceof MarketError && read.reason.code === "rate_limited"));
});

test("continuation pages wait for a local refill before spending another request", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const fake = createFakeCoingecko();
  const waits: number[] = [];
  const client = new CoingeckoClient({
    apiKey: randomUUID(), baseUrl, fetch: fake.fetch,
    sleep: async (ms) => { waits.push(ms); now += ms; },
  });
  for (let i = 0; i < 12; i += 1) await client.get(path);
  await assert.rejects(client.get(path), { code: "rate_limited" });
  await client.get(path, {}, { waitForRefill: true });
  assert.deepEqual(waits, [200]);
  assert.equal(fake.calls.length, 13);
});
