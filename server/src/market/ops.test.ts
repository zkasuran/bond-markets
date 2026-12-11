import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { inviteDevice } from "../../test/helpers/invite-device.js";
import { CONTRACT_TIME } from "../../test/helpers/market-contracts.js";
import { config } from "../config.js";
import { buildApp } from "../index.js";
import { CoingeckoClient, runOptionalMarketWork } from "./client.js";
import { MarketMetrics } from "./metrics.js";
import { createMarketService } from "./service.js";

const opsUrl = "/v1/ops/metrics";
const trending = "/v1/market/trending";
const prices = (mint: string) => `/v1/market/prices?addresses=${mint}`;

async function setup(t: TestContext, monthlyCredits: number) {
  let clock = CONTRACT_TIME;
  const now = () => clock;
  const apiKey = randomUUID();
  const previousBearer = config.bondBearer;
  const previousKey = process.env.COINGECKO_API_KEY;
  config.bondBearer = randomUUID();
  process.env.COINGECKO_API_KEY = apiKey;
  t.after(() => {
    config.bondBearer = previousBearer;
    if (previousKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = previousKey;
  });
  const fake = createFakeCoingecko();
  const metrics = new MarketMetrics({ monthlyCredits, now });
  const client = new CoingeckoClient({ apiKey, baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch, sleep: async () => {}, metrics });
  // The health route has its own transport. Keep it on the same fake as the market client.
  t.mock.method(globalThis, "fetch", fake.fetch);
  const logs: string[] = [];
  const app = await buildApp({ market: { client, now }, logStream: { write: (line) => logs.push(line) } });
  t.after(async () => { await app.close(); metrics.close(); });
  const headers = { authorization: `Bearer ${config.bondBearer}` };
  const device = inviteDevice();
  return { app, fake, client, metrics, now, apiKey, logs, device,
    read: (url: string) => app.inject({ url, headers: device.headers }),
    report: () => app.inject({ url: opsUrl, headers }),
    advance: (ms: number) => { clock += ms; },
  };
}

test("only the operator can read usage; the JSON log and response count actual market requests", async (t) => {
  const { app, read, report, fake, apiKey, logs, device } = await setup(t, 10);
  assert.equal((await app.inject(opsUrl)).statusCode, 401);
  assert.equal((await read(opsUrl)).statusCode, 403);
  assert.equal((await app.inject({ url: opsUrl, headers: { authorization: `Bearer ${randomUUID()}` } })).statusCode, 401);
  assert.equal(fake.calls.length, 0);

  // The provider echoes the key on an error. The retry is one more credit. The subsequent hit costs none.
  fake.failNext(503, { body: apiKey });
  assert.equal((await read(prices(COINGECKO_MINTS.jup))).statusCode, 200);
  assert.equal((await read(prices(COINGECKO_MINTS.jup))).statusCode, 200);
  assert.equal(fake.calls.length, 2);
  const response = await report();
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  const contract = JSON.parse(readFileSync(new URL("../../test/contracts/ops-metrics.json", import.meta.url), "utf8"));
  assert.deepEqual(response.json(), contract);
  assert.equal(contract.day.restCalls, fake.calls.length);
  assert.equal(contract.day.cacheHitRate, 0.5);

  app.log.error({ headers: { "x-cg-pro-api-key": apiKey, authorization: device.headers.authorization } }, "Market diagnostic");
  const records = logs.map((line) => JSON.parse(line));
  assert.deepEqual(records.find((record) => record.event === "coingecko_usage")?.month, contract.month);
  assert.ok(records.some((record) => record.headers?.["x-cg-pro-api-key"] === "[Redacted]"));
  assert.ok([response.body, ...logs].every((line) => !line.includes(apiKey) && !line.includes(device.headers.authorization.slice(7))));
});

test("paused discovery serves a recent snapshot, skips cold refreshes and leaves device quotes running", async (t) => {
  const { read, report, fake, advance } = await setup(t, 3);
  const original = await read(trending);
  assert.equal(original.statusCode, 200);
  assert.equal((await read(prices(COINGECKO_MINTS.jup))).statusCode, 200);
  assert.equal((await report()).json().budget.optionalPaused, true);
  assert.deepEqual((await read(trending)).json(), original.json());
  advance(60_000);
  assert.deepEqual((await read(trending)).json(), { ...original.json(), stale: true });
  for (const path of ["new", "screen?preset=big_volume", "stocks"]) {
    const blocked = await read(`/v1/market/${path}`);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json().error, "budget_paused");
  }
  assert.equal(fake.calls.length, 2);
  for (const mint of [COINGECKO_MINTS.jup, COINGECKO_MINTS.bonk]) {
    const response = await read(prices(mint));
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().stale, false);
  }
  assert.equal((await report()).json().month.estimatedCredits, 4);
  advance(31 * 24 * 60 * 60_000);
  assert.equal((await read(trending)).json().stale, false);
  assert.equal((await report()).json().month.restCalls, 1);
});

test("retries and nested reads in optional work cannot spend into the reserve", async (t) => {
  const { read, fake, client, metrics, now } = await setup(t, 2);
  fake.failNext(503);
  const market = createMarketService({ client, now });
  await assert.rejects(runOptionalMarketWork(() => market.prices([COINGECKO_MINTS.jup]), metrics), { code: "budget_paused" });
  assert.equal(fake.calls.length, 1);
  let started = false;
  await assert.rejects(runOptionalMarketWork(async () => { started = true; }, metrics), { code: "budget_paused" });
  assert.equal(started, false);
  assert.equal((await read(prices(COINGECKO_MINTS.jup))).statusCode, 200);
  assert.equal(fake.calls.length, 2);
});

test("coalesced health probes count one REST attempt and only a settled hit", async (t) => {
  const { app, fake, report } = await setup(t, 10);
  const [first, concurrent] = await Promise.all([app.inject("/healthz"), app.inject("/healthz")]);
  assert.equal(first.statusCode, 200);
  assert.equal(concurrent.statusCode, 200);
  await app.inject("/healthz");
  assert.deepEqual(fake.calls.map(({ path }) => path), ["/ping"]);
  const { month } = (await report()).json();
  assert.equal(month.restCalls, 1);
  assert.equal(month.cacheHits + month.cacheMisses, 3);
  assert.ok(month.cacheHits >= 1);
});
