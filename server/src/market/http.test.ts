import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { InjectOptions } from "fastify";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { inviteDevice } from "../../test/helpers/invite-device.js";
import { marketContracts } from "../../test/helpers/market-contracts.js";
import { AlertEngine } from "../alerts/engine.js";
import { CallStore } from "../calls/store.js";
import { config } from "../config.js";
import { buildApp, onFatal } from "../index.js";
import { DEVICE_RATE_BURST, HTTP_RATE_BURST, KeyedRateLimiter } from "../limits.js";
import { SeekerChallenges } from "../seeker/siws.js";
import { CoingeckoClient, MarketError } from "./client.js";

const priceUrl = marketContracts["market-prices"];
const streamUrl = `/v1/market/stream?addresses=${COINGECKO_MINTS.jup}`;
const callsUrl = "/v1/calls?room=crew";
const inboxUrl = "/v1/alerts/inbox";
const siwsUrl = "/v1/seeker/siws";
const surfaces = [priceUrl, callsUrl, inboxUrl, siwsUrl];

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "market-http-"));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const rpc = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected RPC read"); });
  const fake = createFakeCoingecko();
  const client = new CoingeckoClient({ apiKey: randomUUID(), fetch: fake.fetch });
  const alerts = new AlertEngine({ dataDir: dir });
  const logs: string[] = [];
  const app = await buildApp({ alerts, market: { client, stream: { apiKey: "" } }, logStream: { write(line) { logs.push(line); } } });
  t.after(() => app.close());
  return { app, fake, rpc, logs, client, alerts, dir };
}

function protectedHeaders(headers: Record<string, unknown>) {
  assert.match(String(headers["cache-control"]), /\bno-store\b/);
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.match(String(headers["strict-transport-security"]), /max-age=[1-9]\d*/);
}

test("all market, calls, alerts and Seeker handlers authenticate before parsing input or contacting a provider", async (t) => {
  const { app, fake, rpc } = await setup(t);
  const routes: InjectOptions[] = [
    { url: streamUrl }, { method: "DELETE", url: `/v1/alerts/${randomUUID()}` },
    ...["/v1/calls/verify", "/v1/alerts", "/v1/seeker/verify"].map((url) => ({ method: "POST" as const, url, payload: {} })),
  ];
  for (const url of [...Object.values(marketContracts), callsUrl, "/v1/calls/leaderboard?room=crew", "/v1/alerts?room=crew", inboxUrl, siwsUrl, "/v1/seeker/key"]) {
    routes.push({ method: "GET", url }, { method: "HEAD", url });
  }
  for (const route of routes) {
    for (const headers of [{}, { authorization: `Bearer ${randomUUID()}` }]) {
      const res = await app.inject({ ...route, headers });
      assert.equal(res.statusCode, 401, `${route.method ?? "GET"} ${route.url}`);
      protectedHeaders(res.headers);
    }
  }
  assert.equal(fake.calls.length, 0);
  assert.equal(rpc.mock.callCount(), 0);
});

test("one device budget follows its DID across peers and all four route families", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { app, fake } = await setup(t);
  const { headers } = inviteDevice();
  for (let i = 0; i < DEVICE_RATE_BURST; i++) {
    const res = await app.inject({ url: surfaces[i % surfaces.length], remoteAddress: `192.0.2.${1 + i % 2}`, headers });
    assert.equal(res.statusCode, 200);
    protectedHeaders(res.headers);
  }
  for (const url of surfaces) {
    const res = await app.inject({ url, remoteAddress: "192.0.2.3", headers });
    assert.equal(res.statusCode, 429);
    protectedHeaders(res.headers);
  }
  assert.equal(fake.calls.length, 1, "cached responses also charge the session budget");
  assert.equal((await app.inject({ url: inboxUrl, remoteAddress: "192.0.2.1", headers: inviteDevice().headers })).statusCode, 200);
  now += 500;
  assert.equal((await app.inject({ url: inboxUrl, headers })).statusCode, 200);
  assert.equal((await app.inject({ url: callsUrl, headers })).statusCode, 429);
});

test("the peer budget includes failed authentication and does not penalize another IP", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { app, fake } = await setup(t);
  const remoteAddress = "192.0.2.2";
  for (let i = 0; i < HTTP_RATE_BURST; i++) {
    assert.equal((await app.inject({ url: surfaces[i % surfaces.length], remoteAddress })).statusCode, 401);
  }
  const { headers } = inviteDevice();
  for (const url of surfaces) {
    const result = await app.inject({ url, headers, remoteAddress });
    assert.equal(result.statusCode, 429);
    protectedHeaders(result.headers);
  }
  assert.equal((await app.inject({ url: inboxUrl, headers, remoteAddress: "192.0.2.3" })).statusCode, 200);
  assert.equal(fake.calls.length, 0);
});

test("the operator credential has a single market budget across IPs", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { app, fake } = await setup(t);
  const previous = config.bondBearer;
  config.bondBearer = randomUUID();
  t.after(() => { config.bondBearer = previous; });
  const headers = { authorization: `Bearer ${config.bondBearer}` };
  for (let i = 0; i < DEVICE_RATE_BURST; i++) assert.equal((await app.inject({ url: callsUrl, headers })).statusCode, 200);
  assert.equal((await app.inject({ url: priceUrl, headers, remoteAddress: "192.0.2.4" })).statusCode, 429);
  assert.equal(fake.calls.length, 0);
  assert.equal((await app.inject({ url: callsUrl, headers: inviteDevice().headers })).statusCode, 200);
});

test("saturated quota tables retain active budgets and reclaim refilled entries", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const limiter = new KeyedRateLimiter(2, 1, 2);
  assert.ok(limiter.allow("a", 2));
  assert.ok(limiter.allow("b"));
  assert.equal(limiter.allow("c"), false);
  assert.equal(limiter.allow("a"), false);
  now += 1_000;
  assert.ok(limiter.allow("c", 2)); // b is fully refilled. a has only one token.
  assert.equal(limiter.allow("a", 2), false);
  assert.ok(limiter.allow("a"));
});

test("oversized URLs, bodies and invalid identifiers stop before storage or upstream reads", async (t) => {
  const { app, alerts, fake, rpc } = await setup(t);
  const { headers } = inviteDevice();
  const remove = t.mock.method(alerts, "remove");
  for (const url of surfaces) {
    const res = await app.inject({ url: `${url}${url.includes("?") ? "&" : "?"}padding=${"a".repeat(8192)}`, headers });
    assert.equal(res.statusCode, 414);
    protectedHeaders(res.headers);
  }
  for (const url of ["/v1/alerts", "/v1/calls/verify", "/v1/seeker/verify"]) {
    const res = await app.inject({ method: "POST", url, headers, payload: { padding: "a".repeat(8192) } });
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().code, "FST_ERR_CTP_BODY_TOO_LARGE");
    protectedHeaders(res.headers);
    const type = await app.inject({ method: "POST", url, headers: { ...headers, "content-type": "application/private-type" }, payload: "abc" });
    assert.equal(type.statusCode, 415);
    assert.equal(type.json().code, "FST_ERR_CTP_INVALID_MEDIA_TYPE");
    assert.doesNotMatch(type.body, /private-type/);
    const bad = await app.inject({ method: "POST", url, headers: { ...headers, "content-type": "application/json" }, payload: "{" });
    assert.equal(bad.statusCode, 400);
  }
  assert.equal((await app.inject({ method: "DELETE", url: `/v1/alerts/${randomUUID()}`, headers, payload: { extra: true } })).statusCode, 413);
  assert.equal((await app.inject({ method: "DELETE", url: "/v1/alerts/not-an-id", headers })).statusCode, 400);
  for (const url of ["/v1/market/wallet/invalid/pnl", "/v1/market/screen?preset=invalid", `/v1/market/token/${COINGECKO_MINTS.jup}/ohlcv?limit=1001`]) {
    assert.equal((await app.inject({ url, headers })).statusCode, 400);
  }
  for (const [path, status] of [["%zz", 400], ["long".repeat(256), 414]] as const) {
    const res = await app.inject({ url: `/v1/market/token/${path}`, headers });
    assert.equal(res.statusCode, status);
    protectedHeaders(res.headers);
    assert.ok(!res.body.includes(path));
  }
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(fake.calls.length, 0);
  assert.equal(rpc.mock.callCount(), 0);
});

test("JSON replies fit the phone's byte budget even when a producer returns oversized data", async (t) => {
  const { app, alerts } = await setup(t);
  const { headers } = inviteDevice();
  const cap = 2 * 1024 * 1024;
  const row = { room: "crew", token: COINGECKO_MINTS.jup, kind: "price_above" as const, threshold: "1", windowMinutes: null, id: randomUUID(), createdAt: "" };
  const space = cap - Buffer.byteLength(JSON.stringify({ rules: [row] }));
  row.createdAt = "é".repeat(Math.floor(space / 2)) + "a".repeat(space % 2);
  t.mock.method(alerts, "list", () => [row]);
  const url = "/v1/alerts?room=crew";
  const exact = await app.inject({ url, headers });
  assert.equal(exact.statusCode, 200);
  assert.equal(exact.rawPayload.length, cap);
  row.createdAt += "a";
  const over = await app.inject({ url, headers });
  assert.equal(over.statusCode, 502);
  assert.ok(over.rawPayload.length < 256);
  assert.equal(Number(over.headers["content-length"]), over.rawPayload.length);
  assert.equal(over.json().error, "upstream");
  protectedHeaders(over.headers);
});

test("production request logs and public errors exclude credentials and provider diagnostics", async (t) => {
  const key = randomUUID();
  const previous = process.env.COINGECKO_API_KEY;
  process.env.COINGECKO_API_KEY = key;
  t.after(() => {
    if (previous === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = previous;
  });
  const { app, alerts, client, logs } = await setup(t);
  const device = inviteDevice();
  const headers = { ...device.headers, "x-cg-pro-api-key": key };
  const diagnostic = `Private provider detail: ${key}`;
  const providerError = () => { throw Object.assign(new Error(diagnostic), { statusCode: 400 }); };
  t.mock.method(client, "get", async () => { throw new MarketError("upstream", diagnostic); });
  t.mock.method(alerts, "list", providerError);
  t.mock.method(CallStore.prototype, "list", providerError);
  t.mock.method(SeekerChallenges.prototype, "issue", providerError);
  for (const [url, status] of [[`/v1/market/search?q=${key}`, 502], [callsUrl, 503], ["/v1/alerts?room=crew", 503], [siwsUrl, 503]] as const) {
    const res = await app.inject({ url, headers });
    assert.equal(res.statusCode, status);
    assert.doesNotMatch(res.body, /Private provider detail/);
    assert.ok(!res.body.includes(key));
    protectedHeaders(res.headers);
  }
  const privatePath = randomUUID();
  await app.inject({ url: `/v1/market/token/${privatePath}?private-query=${key}`, headers });
  app.log.child({ nested: { [key]: true } }).warn("background task");
  app.log.error(new Error(diagnostic));
  app.log.info("Credential in a message: %s", key);
  const stderr = t.mock.method(console, "error", () => {});
  onFatal("test fault", new Error(diagnostic), () => {});
  assert.ok(stderr.mock.callCount() > 0);
  assert.ok(!String(stderr.mock.calls[0].arguments).includes(key));
  assert.ok(logs.every((line) => !line.includes(key) && !line.includes(privatePath) && !line.includes(device.headers.authorization.slice(7))));
  const records = logs.map((line) => JSON.parse(line));
  assert.ok(records.some((log) => log.req?.url === "/v1/market/token/:address"));
  assert.ok(records.some((log) => log.res?.statusCode === 502));
});

test("SSE allocates slots per peer and per device and releases both when the reader closes", async (t) => {
  const { app } = await setup(t);
  const readers = Array.from({ length: 5 }, () => inviteDevice().headers);
  const open = (headers: typeof readers[number], remoteAddress = "192.0.2.1") =>
    app.inject({ url: streamUrl, headers, remoteAddress, payloadAsStream: true });
  const held = await Promise.all(Array.from({ length: 16 }, (_, i) => open(readers[i % 4])));
  assert.ok(held.every((res) => res.statusCode === 200));
  protectedHeaders(held[0].headers);
  assert.equal((await open(readers[4])).statusCode, 429, "a fresh session shares the peer's open-stream cap");
  assert.equal((await open(readers[0], "192.0.2.2")).statusCode, 429, "a different peer shares this device's stream cap");
  assert.equal((await open(readers[4], "192.0.2.2")).statusCode, 200);
  const closed = once(held[0].raw.res, "close");
  held[0].raw.res.destroy();
  await closed;
  assert.equal((await open(readers[0])).statusCode, 200);
});
