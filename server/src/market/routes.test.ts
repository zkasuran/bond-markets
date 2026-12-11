import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Writable } from "node:stream";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import Fastify from "fastify";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { captureMarketContract, CONTRACT_TIME, createMarketContractApp, marketContracts } from "../../test/helpers/market-contracts.js";
import { CoingeckoClient } from "./client.js";
import { marketRoutes } from "./routes.js";
import type { MarketPricesResponse, MarketSearchResponse, MarketTokenResponse } from "./types.js";

const SOLANA = "/onchain/networks/solana";
const PRICES = "/v1/market/prices";
const TOKEN = "/v1/market/token";
const SEARCH = "/v1/market/search";

function marketHarness(t: TestContext, fake = createFakeCoingecko()) {
  const apiKey = randomUUID();
  const logs: string[] = [];
  const app = Fastify({
    logger: { stream: new Writable({ write(chunk, _encoding, done) { logs.push(String(chunk)); done(); } }) },
  });
  const client = new CoingeckoClient({
    apiKey, baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch, sleep: async () => {},
  });
  let now = CONTRACT_TIME;
  t.after(() => app.close());
  return {
    app, fake, apiKey, logs,
    start: () => app.register(marketRoutes, { client, now: () => now }),
    advance: (ms: number) => { now += ms; },
  };
}

for (const [name, url] of Object.entries(marketContracts)) {
  test(`${name} matches its recorded response contract`, async (t) => {
    const app = await createMarketContractApp();
    t.after(() => app.close());
    const contract = new URL(`../../test/contracts/${name}.json`, import.meta.url);
    assert.deepEqual(await captureMarketContract(app, url), JSON.parse(readFileSync(contract, "utf8")));
  });
}

test("market routes reject malformed inputs before calling upstream", async (t) => {
  const { app, fake, start } = marketHarness(t);
  await start();
  const oversizedBatch = Array(31).fill(COINGECKO_MINTS.jup).join(",");
  for (const url of [
    PRICES, `${PRICES}?addresses=${oversizedBatch}`, `${PRICES}?addresses=${COINGECKO_MINTS.jup},`,
    `${PRICES}?addresses=bogus`, `${PRICES}?addresses=${COINGECKO_MINTS.jup}&addresses=${COINGECKO_MINTS.bonk}`,
    `${TOKEN}/not-a-mint`, `${TOKEN}/${"z".repeat(44)}`, `${TOKEN}/%2Ftrending_pools`,
    `${SEARCH}?q=%24`, `${SEARCH}?q=first&q=second`, `${SEARCH}?q=${"a".repeat(101)}`,
  ]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 400, url);
    assert.equal(response.json().error, "bad_request");
  }
  assert.equal(fake.calls.length, 0);
});

test("concurrent price batches with equivalent mints make one upstream call", { timeout: 8_000 }, async (t) => {
  const upstreamStarted = Promise.withResolvers<void>();
  const secondArrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fake = createFakeCoingecko({
    beforeResponse: () => { upstreamStarted.resolve(); return release.promise; },
  });
  const { jup, bonk } = COINGECKO_MINTS;
  const { app, start } = marketHarness(t, fake);
  app.addHook("preHandler", async (request) => {
    if (request.headers["x-test-request"] === "second") secondArrived.resolve();
  });
  await start();
  const first = app.inject(`${PRICES}?addresses=${jup},${bonk}`);
  await upstreamStarted.promise;
  const second = app.inject({ url: `${PRICES}?addresses=${bonk},${jup},${jup}`, headers: { "x-test-request": "second" } });
  try {
    await secondArrived.promise;
    await setImmediate();
    assert.equal(fake.calls.length, 1);
  } finally {
    release.resolve();
  }
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one.statusCode, 200);
  assert.equal(two.statusCode, 200);
  assert.deepEqual(one.json(), two.json());
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(Object.fromEntries(fake.calls[0].url.searchParams), {
    include_24hr_price_change: "true", include_24hr_vol: "true", include_total_reserve_in_usd: "true", include_market_cap: "true",
  });
});

test("an upstream outage returns the last good quote with its original receipt time", async (t) => {
  const { app, fake, start, advance } = marketHarness(t);
  await start();
  const url = `${PRICES}?addresses=${COINGECKO_MINTS.bonk},${COINGECKO_MINTS.fresh}`;
  const initial = await app.inject(url);
  assert.equal(initial.statusCode, 200);
  const fresh = initial.json<MarketPricesResponse>();
  assert.deepEqual(fresh.prices.map(({ address }) => address), [COINGECKO_MINTS.bonk]);
  assert.equal(fresh.stale, false);
  advance(15_000);
  for (let attempt = 0; attempt < 3; attempt += 1) fake.failNext(500);
  const cached = await app.inject(url);
  assert.equal(cached.statusCode, 200);
  assert.deepEqual(cached.json(), { ...fresh, stale: true });
  assert.equal(fake.calls.length, 4);
});

test("a token card gets GT score from /info and does not invent a fresh token's market cap", async (t) => {
  const { app, fake, start } = marketHarness(t);
  await start();
  const mint = COINGECKO_MINTS.fresh;
  const response = await app.inject(`${TOKEN}/${mint}`);
  assert.equal(response.statusCode, 200);
  const { token } = response.json<MarketTokenResponse>();
  assert.equal(token.name, "BADDIE");
  assert.equal(token.symbol, "badd");
  assert.equal(token.marketCapUsd, null);
  assert.equal(token.coingeckoId, null);
  assert.equal(token.gtScore, 19.74025974025974);
  assert.equal(token.topPool?.dex, "pump-fun");
  assert.equal(token.change24hPct, "106.65");
  assert.deepEqual(token.spark, []);
  assert.deepEqual(fake.calls.map(({ path }) => path), [
    `${SOLANA}/tokens/${mint}`, `${SOLANA}/tokens/${mint}/info`,
    `${SOLANA}/tokens/${mint}/ohlcv/hour`, `${SOLANA}/pools/${token.topPool.address}/ohlcv/hour`,
  ]);
  assert.equal(fake.calls[0].url.searchParams.get("include"), "top_pools");
});

test("a card uses the mint's change when the token is the pool's quote side", async (t) => {
  const mint = COINGECKO_MINTS.jup;
  const captured = readCoingeckoFixture("token_jup") as {
    included: Array<{ relationships: Record<"base_token" | "quote_token", unknown> }>;
  };
  const links = captured.included[0].relationships;
  [links.base_token, links.quote_token] = [links.quote_token, links.base_token];
  const path = `${SOLANA}/tokens/${mint}`;
  const fake = createFakeCoingecko({ respond: (call) => call.path === path ? Response.json(captured) : undefined });
  const { app, start } = marketHarness(t, fake);
  await start();
  const response = await app.inject(`${TOKEN}/${mint}`);
  assert.equal(response.statusCode, 200);
  assert.equal(response.json<MarketTokenResponse>().token.change24hPct, "-4.665811713876389");
});

test("search ranks unique base tokens by deepest pool and pins an exact mint", async (t) => {
  const { app, fake, start } = marketHarness(t);
  await start();
  const named = await app.inject(`${SEARCH}?q=%20%24JUP%20`);
  assert.equal(named.statusCode, 200);
  const { results } = named.json<MarketSearchResponse>();
  assert.deepEqual(results.map(({ symbol, liquidityUsd }) => [symbol, liquidityUsd]), [
    ["JupUSD", "6974325.1764"], ["JUP", "1329113.7163"], ["JupSOL", "172010.9847"],
  ]);
  assert.equal(fake.calls[0].url.searchParams.get("network"), "solana");
  assert.equal(fake.calls[0].url.searchParams.get("query"), "jup");
  assert.equal(fake.calls[0].url.searchParams.get("include"), "base_token");

  const mint = COINGECKO_MINTS.jup;
  const exact = await app.inject(`${SEARCH}?q=${mint}`);
  assert.equal(exact.statusCode, 200);
  const matches = exact.json<MarketSearchResponse>().results;
  assert.equal(matches[0].address, mint);
  assert.equal(matches[0].name, "Jupiter");
  assert.equal(matches.filter((match) => match.address === mint).length, 1);
  assert.equal(fake.calls[1].url.searchParams.get("query"), mint);
  assert.equal(fake.calls[2].path, `${SOLANA}/tokens/${mint}`);
});

test("a token response for the wrong mint fails as upstream data", async (t) => {
  const wrongToken = readCoingeckoFixture("token_jup");
  const path = `${SOLANA}/tokens/${COINGECKO_MINTS.bonk}`;
  const fake = createFakeCoingecko({ respond: (call) => call.path === path ? Response.json(wrongToken) : undefined });
  const { app, start } = marketHarness(t, fake);
  await start();
  const response = await app.inject(`${TOKEN}/${COINGECKO_MINTS.bonk}`);
  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, "upstream");
});

test("market error responses and request logs discard upstream key echoes", async (t) => {
  const { app, fake, start, apiKey, logs } = marketHarness(t);
  await start();
  fake.failNext(403, { body: `invalid API key ${apiKey}` });
  const failed = await app.inject(`${PRICES}?addresses=${COINGECKO_MINTS.jup}`);
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.json().error, "upstream");
  assert.ok(!failed.payload.includes(apiKey));
  assert.ok(logs.some((line) => line.includes("request completed")));
  assert.ok(logs.every((line) => !line.includes(apiKey)));
});
