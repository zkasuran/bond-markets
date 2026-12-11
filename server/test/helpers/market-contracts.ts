import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { CoingeckoClient } from "../../src/market/client.js";
import { marketRoutes } from "../../src/market/routes.js";
import { discoverFixtureResponse } from "./discover-fixtures.js";
import { COINGECKO_MINTS, createFakeCoingecko } from "./fake-coingecko.js";

export const CONTRACT_TIME = Date.parse("2026-12-11T12:30:00.000Z");
export const marketContracts = {
  "market-prices": `/v1/market/prices?addresses=${COINGECKO_MINTS.jup},${COINGECKO_MINTS.bonk}`,
  "market-fiat": "/v1/market/fiat?currencies=inr,usd,eur",
  "market-wallet-pnl": "/v1/market/wallet/7jN6hUdNBdkK12wVM2iydxx9hzsxUhUppmr99Aeu6cKb/pnl",
  "market-token": `/v1/market/token/${COINGECKO_MINTS.jup}`,
  "market-token-skr": `/v1/market/token/${COINGECKO_MINTS.skr}`,
  "market-search": "/v1/market/search?q=%24JUP",
  "market-ohlcv": `/v1/market/token/${COINGECKO_MINTS.jup}/ohlcv?tf=1h&limit=3`,
  "market-trades": `/v1/market/token/${COINGECKO_MINTS.jup}/trades`,
  "market-price-at": `/v1/market/price-at?address=${COINGECKO_MINTS.jup}&ts=1796970507`,
  "market-safety": `/v1/market/token/${COINGECKO_MINTS.fresh}/safety`,
  "market-safety-jup": `/v1/market/token/${COINGECKO_MINTS.jup}/safety`,
  "market-trending": "/v1/market/trending",
  "market-new": "/v1/market/new",
  "market-screen": "/v1/market/screen?preset=big_volume",
  "market-stocks": "/v1/market/stocks",
};

export async function createMarketContractApp(
  fake = createFakeCoingecko({ respond: discoverFixtureResponse }),
  now = () => CONTRACT_TIME,
): Promise<FastifyInstance> {
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch });
  const app = Fastify();
  // A fixed clock normalizes timestamps and pool age without hiding fields from the comparison.
  await app.register(marketRoutes, { client, now });
  return app;
}

export async function captureMarketContract(app: FastifyInstance, url: string): Promise<unknown> {
  const response = await app.inject({ method: "GET", url });
  assert.equal(response.statusCode, 200, `${url}: ${response.payload}`);
  return response.json();
}
