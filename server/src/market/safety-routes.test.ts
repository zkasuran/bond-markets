import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import Fastify from "fastify";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { CONTRACT_TIME } from "../../test/helpers/market-contracts.js";
import { CoingeckoClient } from "./client.js";
import { marketRoutes } from "./routes.js";
import type { MarketSafetyResponse } from "./safety.js";

const safetyUrl = (mint: string) => `/v1/market/token/${mint}/safety`;
const tokenPath = (mint: string) => `/onchain/networks/solana/tokens/${mint}`;

function safetyHarness(t: TestContext, fake = createFakeCoingecko()) {
  const app = Fastify();
  const client = new CoingeckoClient({
    apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch, sleep: async () => {},
  });
  let now = CONTRACT_TIME;
  t.after(() => app.close());
  return {
    app, fake,
    start: () => app.register(marketRoutes, { client, now: () => now }),
    advance: (ms: number) => { now += ms; },
  };
}

// Checked against the unmodified provider captures at CONTRACT_TIME.
const recordedExpectations = {
  jup: {
    verdict: "caution", symbol: "JUP", warnings: ["top_ten_holders"],
    holderCount: 824_519, largest: "24.776", topTen: "64.7052", trades1h: [38, 30], trades24h: [442, 516],
  },
  bonk: {
    // 155 sells is below 2 x 78 buys. The honeypot flag is unknown.
    verdict: "unknown", symbol: "Bonk", warnings: [],
    holderCount: 1_015_336, largest: "10.6207", topTen: "40.4018", trades1h: [78, 155], trades24h: [3764, 4328],
  },
  skr: {
    // Minting is enabled at a $62.5M market cap. Concentration and 37 sells to 13 buys also flag.
    verdict: "caution", symbol: "SKR", warnings: ["mint_authority", "top_holder", "top_ten_holders", "sell_pressure_1h"],
    holderCount: 46_227, largest: "48.6985", topTen: "61.4269", trades1h: [13, 37], trades24h: [482, 743],
  },
  fresh: {
    // The top pool has $1,827.6081 of liquidity and is 1,182 seconds old. The curve is 1.75% complete.
    verdict: "caution", symbol: "badd", warnings: ["liquidity", "pool_age", "launchpad"],
    holderCount: null, largest: null, topTen: null, trades1h: [11, 4], trades24h: [11, 4],
  },
} satisfies Record<string, { verdict: string; symbol: string; warnings: string[]; holderCount: number | null;
  largest: string | null; topTen: string | null; trades1h: [number, number]; trades24h: [number, number] }>;

for (const name of ["jup", "bonk", "skr", "fresh"] as const) {
  test(`${name} safety matches the hand-checked capture`, async (t) => {
    const { app, start, fake } = safetyHarness(t);
    await start();
    const mint = COINGECKO_MINTS[name];
    const expected = recordedExpectations[name];
    const response = await app.inject(safetyUrl(mint));
    assert.equal(response.statusCode, 200);
    const report = response.json<MarketSafetyResponse>();
    assert.equal(report.address, mint);
    assert.equal(report.symbol, expected.symbol);
    assert.equal(report.verdict, expected.verdict);
    assert.deepEqual(report.reasons.filter(({ level }) => level === "danger" || level === "caution").map(({ code }) => code), expected.warnings);
    assert.equal(report.reasons.find(({ code }) => code === "honeypot")?.level, "unknown");
    assert.equal(report.facts.honeypot, null);
    assert.equal(report.facts.holderCount, expected.holderCount);
    assert.equal(report.facts.topHolderPct, expected.largest);
    assert.equal(report.facts.topTenHoldersPct, expected.topTen);
    assert.deepEqual(report.facts.topPool?.trades1h, { buys: expected.trades1h[0], sells: expected.trades1h[1] });
    assert.deepEqual(report.facts.topPool?.trades24h, { buys: expected.trades24h[0], sells: expected.trades24h[1] });
    assert.equal(report.fetchedAt, new Date(CONTRACT_TIME).toISOString());
    const path = tokenPath(mint);
    assert.deepEqual(fake.calls.map((call) => call.path), [path, `${path}/info`, `${path}/top_holders`]);
    assert.equal(fake.calls[0].url.searchParams.get("include"), "top_pools");
    assert.equal(fake.calls[2].url.searchParams.get("holders"), "10");
  });
}

test("missing fields and optional 404s produce explicit unknown reasons", async (t) => {
  const { bonk: mint } = COINGECKO_MINTS;
  const path = tokenPath(mint);
  const fake = createFakeCoingecko({ respond: (call) => {
    if (call.path === path) return Response.json({ data: { id: `solana_${mint}`, type: "token", attributes: { address: mint } } });
    if (call.path === `${path}/info`) return Response.json({ data: null });
    if (call.path === `${path}/top_holders`) return new Response(null, { status: 404 });
  } });
  const { app, start } = safetyHarness(t, fake);
  await start();
  const response = await app.inject(safetyUrl(mint));
  assert.equal(response.statusCode, 200);
  const report = response.json<MarketSafetyResponse>();
  assert.equal(report.symbol, null);
  assert.equal(report.verdict, "unknown");
  assert.equal(report.facts.topPool, null);
  assert.equal(report.facts.holderCount, null);
  assert.deepEqual(report.reasons.map(({ code }) => code), [
    "honeypot", "freeze_authority", "mint_authority", "top_holder", "top_ten_holders", "developer_holding",
    "liquidity", "pool_age", "sell_pressure_1h", "trade_counts_24h", "gt_score", "holder_count",
  ]);
  assert.ok(report.reasons.every(({ level, value }) => level === "unknown" && value === null));
});

test("the scanner reads documented danger flags even when other checks lack data", async (t) => {
  const mint = COINGECKO_MINTS.fresh;
  const info = readCoingeckoFixture("token_info_fresh") as { data: { attributes: Record<string, unknown> } };
  Object.assign(info.data.attributes, { is_honeypot: true, freeze_authority: "yes", mint_authority: "yes" });
  const fake = createFakeCoingecko({ respond: (call) => call.path === `${tokenPath(mint)}/info` ? Response.json(info) : undefined });
  const { app, start } = safetyHarness(t, fake);
  await start();
  const response = await app.inject(safetyUrl(mint));
  assert.equal(response.statusCode, 200);
  const report = response.json<MarketSafetyResponse>();
  assert.equal(report.verdict, "danger");
  assert.deepEqual(report.reasons.filter(({ level }) => level === "danger").map(({ code }) => code), [
    "honeypot", "freeze_authority", "mint_authority",
  ]);
  assert.equal(report.facts.topHolderPct, null);
  assert.match(report.reasons.find(({ code }) => code === "mint_authority")!.text, /fully diluted value is \$6,769\.24/);
});

function bonkWithEditedPool(edit: (pool: {
  attributes: { pool_created_at: string; transactions: Record<string, unknown> };
  relationships: Record<string, unknown>;
}) => void) {
  const token = readCoingeckoFixture("token_bonk") as { included: Array<Parameters<typeof edit>[0]> };
  edit(token.included[0]);
  return token;
}

test("the top pool's trade direction follows the scanned mint on the quote side", async (t) => {
  const mint = COINGECKO_MINTS.bonk;
  const token = bonkWithEditedPool(({ attributes, relationships }) => {
    [relationships.base_token, relationships.quote_token] = [relationships.quote_token, relationships.base_token];
    attributes.transactions.h1 = { buys: 3, sells: 1 };
  });
  const fake = createFakeCoingecko({ respond: (call) => call.path === tokenPath(mint) ? Response.json(token) : undefined });
  const { app, start } = safetyHarness(t, fake);
  await start();
  const response = await app.inject(safetyUrl(mint));
  assert.equal(response.statusCode, 200);
  const { facts, reasons } = response.json<MarketSafetyResponse>();
  assert.deepEqual(facts.topPool?.trades1h, { buys: 1, sells: 3 });
  assert.deepEqual(facts.topPool?.trades24h, { buys: 4328, sells: 3764 });
  assert.equal(reasons.find(({ code }) => code === "sell_pressure_1h")?.level, "caution");
});

test("a future pool date and incomplete counts stay unknown", async (t) => {
  const mint = COINGECKO_MINTS.bonk;
  const token = bonkWithEditedPool(({ attributes }) => {
    attributes.pool_created_at = new Date(CONTRACT_TIME + 60_000).toISOString();
    attributes.transactions.h1 = { sells: 2 };
  });
  const fake = createFakeCoingecko({ respond: (call) => call.path === tokenPath(mint) ? Response.json(token) : undefined });
  const { app, start } = safetyHarness(t, fake);
  await start();
  const response = await app.inject(safetyUrl(mint));
  assert.equal(response.statusCode, 200);
  const { facts, reasons } = response.json<MarketSafetyResponse>();
  assert.equal(facts.topPool?.ageSeconds, null);
  assert.equal(facts.topPool?.trades1h, null);
  assert.equal(reasons.find(({ code }) => code === "pool_age")?.level, "unknown");
  assert.equal(reasons.find(({ code }) => code === "sell_pressure_1h")?.level, "unknown");
});

test("unrelated token info, top holders and pool are ignored", async (t) => {
  const mint = COINGECKO_MINTS.bonk;
  const path = tokenPath(mint);
  const token = bonkWithEditedPool(({ relationships }) => { relationships.base_token = relationships.quote_token; });
  const fake = createFakeCoingecko({ respond: (call) => {
    if (call.path === path) return Response.json(token);
    if (call.path === `${path}/info`) return Response.json(readCoingeckoFixture("token_info_skr"));
    if (call.path === `${path}/top_holders`) return Response.json(readCoingeckoFixture("top_holders_skr"));
  } });
  const { app, start } = safetyHarness(t, fake);
  await start();
  const response = await app.inject(safetyUrl(mint));
  assert.equal(response.statusCode, 200);
  const { verdict, symbol, facts } = response.json<MarketSafetyResponse>();
  assert.equal(verdict, "unknown");
  assert.equal(symbol, "Bonk");
  assert.equal(facts.mintAuthority, null);
  assert.equal(facts.topHolderPct, null);
  assert.equal(facts.topPool, null);
});

test("unconfirmed launchpad progress is shown without guessing graduation", async (t) => {
  const mint = COINGECKO_MINTS.fresh;
  const path = tokenPath(mint);
  const token = readCoingeckoFixture("token_fresh") as { data: { attributes: Record<string, unknown> } };
  token.data.attributes.launchpad_details = { graduation_percentage: 100 };
  const fake = createFakeCoingecko({ respond: (call) => {
    if (call.path === path) return Response.json(token);
    if (call.path === `${path}/info`) return new Response(null, { status: 404 });
  } });
  const { app, start } = safetyHarness(t, fake);
  await start();
  const response = await app.inject(safetyUrl(mint));
  assert.equal(response.statusCode, 200);
  const { facts, reasons } = response.json<MarketSafetyResponse>();
  assert.deepEqual(facts.launchpad, { completed: null, graduationPct: 100 });
  const launchpad = reasons.find(({ code }) => code === "launchpad");
  assert.equal(launchpad?.level, "unknown");
  assert.match(launchpad!.text, /100%/);
});

test("the safety route validates mints and returns 404 for an unindexed token", async (t) => {
  const { app, fake, start } = safetyHarness(t);
  await start();
  for (const mint of ["not-a-mint", "%2Ftrending_pools"]) {
    const response = await app.inject(safetyUrl(mint));
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, "bad_request");
  }
  assert.equal(fake.calls.length, 0);
  const response = await app.inject(safetyUrl(COINGECKO_MINTS.sol));
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error, "not_found");
});

test("concurrent scans coalesce and an outage preserves the last receipt time", { timeout: 15_000 }, async (t) => {
  const upstreamStarted = Promise.withResolvers<void>();
  const secondArrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fake = createFakeCoingecko({ beforeResponse: () => { upstreamStarted.resolve(); return release.promise; } });
  const { app, start, advance } = safetyHarness(t, fake);
  app.addHook("preHandler", async (request) => {
    if (request.headers["x-test-request"] === "second") secondArrived.resolve();
  });
  await start();
  const mint = COINGECKO_MINTS.jup;
  const url = safetyUrl(mint);
  const first = app.inject(url);
  await upstreamStarted.promise;
  const second = app.inject({ url, headers: { "x-test-request": "second" } });
  try {
    await secondArrived.promise;
    await setImmediate();
    assert.equal(fake.calls.length, 3);
  } finally {
    release.resolve();
  }
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one.statusCode, 200);
  assert.equal(two.statusCode, 200);
  const original = one.json<MarketSafetyResponse>();
  assert.deepEqual(two.json(), original);
  assert.equal(original.stale, false);

  advance(59_999);
  assert.deepEqual((await app.inject(url)).json(), original);
  assert.equal(fake.calls.length, 3);

  advance(1);
  for (let i = 0; i < 3; i += 1) fake.failNext(500, { path: `${tokenPath(mint)}/info` });
  const stale = await app.inject(url);
  assert.equal(stale.statusCode, 200);
  assert.deepEqual(stale.json(), { ...original, stale: true });
  assert.equal(fake.calls.length, 8);

  const refreshed = await app.inject(url);
  assert.equal(refreshed.statusCode, 200);
  const report = refreshed.json<MarketSafetyResponse>();
  assert.equal(report.stale, false);
  assert.equal(report.fetchedAt, new Date(CONTRACT_TIME + 60_000).toISOString());
  assert.equal(fake.calls.length, 11);
});
