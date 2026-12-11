import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { discoverFixtureResponse } from "../../test/helpers/discover-fixtures.js";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { CONTRACT_TIME, createMarketContractApp } from "../../test/helpers/market-contracts.js";
import type { MarketPoolListResponse, MarketScreenResponse, MarketStocksResponse } from "./discover-types.js";

const DISCOVER = "/v1/market";
const SOLANA = "/onchain/networks/solana";
const STOCKS = `${DISCOVER}/stocks`;

async function harness(t: TestContext, fake = createFakeCoingecko({ respond: discoverFixtureResponse })) {
  let now = CONTRACT_TIME;
  const app = await createMarketContractApp(fake, () => now);
  t.after(() => app.close());
  return { app, fake, advance: (ms: number) => { now += ms; } };
}

test("Discover shows ranked pools with base token prices and pool safety hints", async (t) => {
  const { app, fake } = await harness(t);
  const trending = await app.inject(`${DISCOVER}/trending`);
  const latest = await app.inject(`${DISCOVER}/new`);
  assert.equal(trending.statusCode, 200);
  assert.equal(latest.statusCode, 200);

  const trend = trending.json<MarketPoolListResponse>();
  const first = trend.pools[0];
  assert.equal(trend.pools.length, 10);
  assert.equal(first.baseToken.name, "パンチ");
  assert.equal(first.priceUsd, "0.00483021748715545749910156838182297572277048793038661472102557375");
  assert.equal(first.change24hPct, "857.317");
  assert.equal(first.liquidityUsd, "460734.1684");
  assert.equal(first.volume24hUsd, "9264408.25713869");
  assert.equal(first.safetyHint, null);
  const punchPools = trend.pools.filter((pool) => pool.baseToken.address === first.baseToken.address);
  assert.equal(new Set(punchPools.map(({ address }) => address)).size, 2);

  const fresh = latest.json<MarketPoolListResponse>().pools[0];
  assert.equal(fresh.baseToken.address, COINGECKO_MINTS.fresh);
  assert.equal(fresh.ageSeconds, 1182);
  assert.equal(fresh.safetyHint, "Liquidity is below $10,000");
  assert.equal(latest.json<MarketPoolListResponse>().pools.at(-1)?.safetyHint, "Pool is less than 24 hours old");
  assert.deepEqual(fake.calls.map(({ path, url }) => [path, Object.fromEntries(url.searchParams)]), [
    [`${SOLANA}/trending_pools`, { duration: "1h", include: "base_token" }],
    [`${SOLANA}/new_pools`, { include: "base_token" }],
  ]);
});

test("the screener sends only server-owned Solana filters and caches each preset", async (t) => {
  const { app, fake, advance } = await harness(t);
  const path = `${DISCOVER}/screen`;
  for (const suffix of ["", "?preset=base", "?preset=constructor", "?preset=big_volume&preset=liquid_movers"]) {
    assert.equal((await app.inject(`${path}${suffix}`)).statusCode, 400, suffix);
  }
  assert.equal(fake.calls.length, 0);

  const bigVolume = `${path}?preset=big_volume`;
  for (const preset of ["big_volume", "liquid_movers", "fresh_but_liquid"]) {
    const response = await app.inject(`${path}?preset=${preset}&networks=base&reserve_in_usd_min=0`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.json<MarketScreenResponse>().preset, preset);
  }

  const big = await app.inject(bigVolume);
  assert.equal(big.json<MarketScreenResponse>().pools[0].baseToken.symbol, "SLUSD");
  assert.equal(big.json<MarketScreenResponse>().pools[0].change24hPct, "-2.59");
  assert.deepEqual(fake.calls.map(({ path, url }) => [path, Object.fromEntries(url.searchParams)]), [
    ["/onchain/pools/megafilter", { networks: "solana", include: "base_token", sort: "h24_volume_usd_desc", reserve_in_usd_min: "100000" }],
    ["/onchain/pools/megafilter", {
      networks: "solana", include: "base_token", sort: "h24_price_change_percentage_desc", reserve_in_usd_min: "100000",
      price_change_percentage_min: "5", price_change_percentage_duration: "24h",
    }],
    ["/onchain/pools/megafilter", {
      networks: "solana", include: "base_token", sort: "pool_created_at_desc", reserve_in_usd_min: "25000", pool_created_hour_max: "24",
    }],
  ]);

  advance(60_000);
  const refreshed = await app.inject(bigVolume);
  assert.notEqual(refreshed.json<MarketScreenResponse>().asOf, big.json<MarketScreenResponse>().asOf);
  assert.equal(fake.calls.length, 4);
});

test("the screener rejects rows with a conflicting network and repeated pool identities", async (t) => {
  const recorded = readCoingeckoFixture("megafilter") as {
    data: Array<{ id: string; relationships: Record<string, unknown> }>;
  };
  const [solanaPool, otherPool] = recorded.data;
  otherPool.relationships.network = { data: { id: "base", type: "network" } };
  const fake = createFakeCoingecko({ respond: () => Response.json({ data: [otherPool, solanaPool, solanaPool] }) });
  const { app } = await harness(t, fake);
  const response = await app.inject(`${DISCOVER}/screen?preset=big_volume`);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json<MarketScreenResponse>().pools.map(({ address }) => `solana_${address}`), [solanaPool.id]);
});

test("stocks match Solana venues and canonical mints before joining underlying prices", async (t) => {
  const appleTickers = readCoingeckoFixture("rwa_tickers_aapl") as { tickers: Array<Record<string, unknown>> };
  const goldTickers = readCoingeckoFixture("rwa_tickers_xau") as { tickers: Array<Record<string, unknown>> };
  const [appleTicker] = appleTickers.tickers;
  const [goldTicker] = goldTickers.tickers;
  const fake = createFakeCoingecko({
    respond(call) {
      if (call.path === "/rwas/apple/tickers") {
        return Response.json({ tickers: [
          ...appleTickers.tickers,
          { ...appleTicker, base: "0XB200000000000000000000C2E324D24D7EECD1FB" },
          { ...appleTicker, is_stale: true },
          { ...appleTicker, is_anomaly: true },
        ] });
      }
      if (call.path === "/rwas/gold/tickers") {
        return Response.json({ tickers: [
          ...goldTickers.tickers,
          { ...goldTicker, coin_id: "vnx-gold", base: "9TPL8droGJ7jThsq4momaoz6uhTcvX2SeMqipoPmNa8R" },
        ] });
      }
      if (call.path === "/derivatives/underlyings") {
        return Response.json([
          { id: "apple", underlying_type: "coin", current_price: 1 },
          { id: "gold", underlying_type: "rwa", current_price: 3_705.5 },
          { id: "apple", underlying_type: "rwa", current_price: 342.5 },
        ]);
      }
      return discoverFixtureResponse(call);
    },
  });
  const { app } = await harness(t, fake);
  const response = await app.inject(STOCKS);
  assert.equal(response.statusCode, 200);
  const { stocks } = response.json<MarketStocksResponse>();
  assert.deepEqual(stocks.map(({ id, referenceUnit, referencePriceUsd }) => [id, referenceUnit, referencePriceUsd]), [
    ["apple", "share", "342.5"], ["gold", "troy_ounce", "3705.5"],
  ]);
  const [apple, gold] = stocks;
  assert.equal(apple.markets.length, 6);
  assert.equal(apple.markets[0].address, "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp");
  assert.equal(apple.markets[0].priceUsd, "341.11");
  assert.equal(apple.markets[0].tradedAt, "2026-12-11T12:22:49.000Z");
  assert.equal(gold.markets.length, 1);
  assert.equal(gold.markets[0].dex, "meteora");
  assert.equal(gold.markets[0].priceUsd, "3707.75");
  assert.ok(stocks.every(({ markets }) => markets.every(({ network }) => network === "solana")));

  const paths = new Map(fake.calls.map(({ path, url }) => [path, Object.fromEntries(url.searchParams)]));
  assert.deepEqual(paths.get("/rwas/apple"), { tokens: "true" });
  assert.deepEqual(paths.get("/rwas/gold/tickers"), { dex_pair_format: "contract_address", order: "volume_desc" });
  assert.deepEqual(paths.get("/derivatives/underlyings"), { underlying_type: "rwa", rwa_ids: "apple,gold" });
});

test("stocks keep one snapshot for ten minutes and retain missing reference prices", async (t) => {
  const { app, fake, advance } = await harness(t);
  const [first, concurrent] = await Promise.all([app.inject(STOCKS), app.inject(STOCKS)]);
  assert.equal(first.statusCode, 200);
  assert.equal(concurrent.statusCode, 200);
  assert.deepEqual(concurrent.json(), first.json());
  const body = first.json<MarketStocksResponse>();
  assert.deepEqual(body.stocks.map(({ referencePriceUsd }) => referencePriceUsd), [null, null]);
  assert.equal(fake.calls.length, 6);

  advance(599_999);
  assert.deepEqual((await app.inject(STOCKS)).json(), body);
  assert.equal(fake.calls.length, 6);

  advance(1);
  const refresh = await app.inject(STOCKS);
  assert.equal(refresh.statusCode, 200);
  assert.equal(Date.parse(refresh.json<MarketStocksResponse>().asOf), CONTRACT_TIME + 600_000);
  assert.equal(fake.calls.length, 12);
});

test("metadata-only RWA records do not turn uppercased ticker addresses into mints", async (t) => {
  const { app, fake } = await harness(t, createFakeCoingecko());
  const response = await app.inject(STOCKS);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json<MarketStocksResponse>().stocks, []);
  assert.deepEqual(fake.calls.map(({ path }) => path), ["/rwas/list", "/rwas/apple"]);
});
