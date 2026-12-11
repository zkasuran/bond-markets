import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { CoingeckoClient } from "../../src/market/client.js";
import { marketRoutes } from "../../src/market/routes.js";
import { COINGECKO_MINTS, createFakeCoingecko } from "./fake-coingecko.js";

export const CONTRACT_TIME = Date.parse("2026-12-11T12:30:00.000Z");
export const marketContracts = {
  "market-prices": `/v1/market/prices?addresses=${COINGECKO_MINTS.jup},${COINGECKO_MINTS.bonk}`,
  "market-token": `/v1/market/token/${COINGECKO_MINTS.jup}`,
  "market-search": "/v1/market/search?q=%24JUP",
  "market-ohlcv": `/v1/market/token/${COINGECKO_MINTS.jup}/ohlcv?tf=1h&limit=3`,
  "market-price-at": `/v1/market/price-at?address=${COINGECKO_MINTS.jup}&ts=1796970507`,
};

export async function createMarketContractApp(): Promise<FastifyInstance> {
  const fake = createFakeCoingecko();
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch });
  const app = Fastify();
  // A fixed clock normalizes timestamps and pool age without hiding fields from the comparison.
  await app.register(marketRoutes, { client, now: () => CONTRACT_TIME });
  return app;
}

export async function captureMarketContract(app: FastifyInstance, url: string): Promise<unknown> {
  const response = await app.inject({ method: "GET", url });
  assert.equal(response.statusCode, 200, `${url}: ${response.payload}`);
  return response.json();
}
