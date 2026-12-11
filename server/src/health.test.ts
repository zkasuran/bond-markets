import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { buildApp } from "./index.js";

async function healthApp(t: TestContext, apiKey: string, baseUrl = "") {
  const originalKey = process.env.COINGECKO_API_KEY;
  const originalUrl = process.env.COINGECKO_BASE_URL;
  t.after(() => {
    if (originalKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = originalKey;
    if (originalUrl === undefined) delete process.env.COINGECKO_BASE_URL;
    else process.env.COINGECKO_BASE_URL = originalUrl;
  });
  process.env.COINGECKO_API_KEY = apiKey;
  process.env.COINGECKO_BASE_URL = baseUrl;
  const app = await buildApp();
  t.after(() => app.close());
  return app;
}

test("healthz reports the release and shares one authenticated ping across requests", async (t) => {
  const apiKey = randomUUID();
  const ping = t.mock.method(globalThis, "fetch", async (_url: string, _options: RequestInit) => {
    await setImmediate();
    return new Response(apiKey);
  });
  const app = await healthApp(t, apiKey);
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: new URL("../", import.meta.url),
    encoding: "utf8",
  }).trim();
  const concurrent = await Promise.all([app.inject("/healthz"), app.inject("/healthz")]);
  for (const reply of [...concurrent, await app.inject("/healthz")]) {
    assert.equal(reply.statusCode, 200);
    assert.equal(reply.headers["cache-control"], "no-store");
    assert.ok(!reply.body.includes(apiKey), "the probe response must stay private");
    assert.deepEqual(reply.json(), { ok: true, version, commit, coingecko: { reachable: true } });
  }
  assert.equal(ping.mock.callCount(), 1);
  const [url, options] = ping.mock.calls[0].arguments;
  assert.equal(url, "https://pro-api.coingecko.com/api/v3/ping");
  assert.ok(new Headers(options?.headers).get("x-cg-pro-api-key") === apiKey, "ping needs its API key");
  assert.equal(options?.redirect, "error");
  assert.ok(options?.signal instanceof AbortSignal);
});

test("healthz caches an outage and probes again after the cache expires", async (t) => {
  const apiKey = randomUUID();
  let now = 0;
  let upstreamStatus = 503;
  t.mock.method(performance, "now", () => now);
  const ping = t.mock.method(globalThis, "fetch", async (_url: string) => new Response(apiKey, { status: upstreamStatus }));
  const app = await healthApp(t, apiKey, "https://market.example/api/v3/");
  for (const reply of [await app.inject("/healthz"), await app.inject("/healthz")]) {
    assert.equal(reply.statusCode, 200);
    assert.ok(!reply.body.includes(apiKey), "the upstream error body must stay private");
    assert.equal(reply.json().ok, true);
    assert.deepEqual(reply.json().coingecko, { reachable: false });
  }
  assert.equal(ping.mock.callCount(), 1);
  assert.equal(ping.mock.calls[0].arguments[0], "https://market.example/api/v3/ping");

  upstreamStatus = 200;
  now += 60_000;
  const recovered = await app.inject("/healthz");
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.json().coingecko.reachable, true);
  assert.equal(ping.mock.callCount(), 2);
});

test("healthz hides network errors and leaves the lightweight health route alone", async (t) => {
  const apiKey = randomUUID();
  const ping = t.mock.method(globalThis, "fetch", async () => { throw new Error(apiKey); });
  const app = await healthApp(t, apiKey);
  assert.deepEqual((await app.inject("/health")).json(), { ok: true });
  assert.equal(ping.mock.callCount(), 0);

  const reply = await app.inject("/healthz");
  assert.equal(reply.statusCode, 200);
  assert.equal(reply.json().coingecko.reachable, false);
  assert.ok(!reply.body.includes(apiKey), "the exception must stay private");
});

test("healthz makes no upstream request without a configured key", async (t) => {
  const ping = t.mock.method(globalThis, "fetch", async () => new Response());
  const app = await healthApp(t, "");
  const reply = await app.inject("/healthz");
  assert.equal(reply.statusCode, 200);
  assert.equal(reply.json().coingecko.reachable, false);
  assert.equal(ping.mock.callCount(), 0);
});
