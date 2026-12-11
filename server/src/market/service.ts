import { MarketCache } from "./cache.js";
import { getCoingeckoClient, getMarketMetrics, MarketError, type MarketReader } from "./client.js";
import { createDiscoverService } from "./discover.js";
import { createFiatReader } from "./fiat.js";
import { createMarketHistory, getMarketHistory } from "./history.js";
import { mapSafety, SAFETY_HOLDER_LIMIT } from "./safety-data.js";
import type { MarketSafety, MarketSafetyResponse } from "./safety.js";
import { isSolanaMint, mapExactToken, mapPrices, mapSearch, mapToken, marketResponse } from "./shape.js";
import { createMarketTradesReader } from "./trades.js";
import { createWalletPnlReader } from "./wallet-pnl.js";
import type {
  MarketPrice,
  MarketPricesResponse,
  MarketSearchResponse,
  MarketSearchResult,
  MarketToken,
  MarketTokenResponse,
} from "./types.js";

const SOLANA_PATH = "/onchain/networks/solana";
const SIMPLE_PRICE_PATH = "/onchain/simple/networks/solana/token_price";
const PRICES_TTL_MS = 15_000;
const TOKEN_TTL_MS = 30_000;
const SAFETY_TTL_MS = 60_000;
const SEARCH_TTL_MS = 60_000;
const MAX_SEARCH_LENGTH = 100;
export const MAX_PRICE_ADDRESSES = 30;

export interface MarketServiceOptions {
  client?: MarketReader;
  now?: () => number;
}

async function optionalResource<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof MarketError && error.code === "not_found") return null;
    throw error;
  }
}

export function createMarketService(options: MarketServiceOptions = {}) {
  const { client = getCoingeckoClient(), now = Date.now } = options;
  const history = options.client || options.now ? createMarketHistory(client, now) : getMarketHistory();
  const cacheOptions = { now, metrics: getMarketMetrics(client) };
  const pricesCache = new MarketCache<{ prices: MarketPrice[] }>(cacheOptions);
  const tokenCache = new MarketCache<{ token: MarketToken }>(cacheOptions);
  const safetyCache = new MarketCache<MarketSafety>(cacheOptions);
  const searchCache = new MarketCache<{ results: MarketSearchResult[] }>(cacheOptions);

  function tokenData(address: string): Promise<unknown> {
    return client.get(`${SOLANA_PATH}/tokens/${address}`, { include: "top_pools" });
  }

  async function prices(input: readonly string[]): Promise<MarketPricesResponse> {
    if (!input.length || input.length > MAX_PRICE_ADDRESSES || !input.every(isSolanaMint)) {
      throw new MarketError("bad_request");
    }
    const addresses = [...new Set(input)].sort();
    const key = addresses.join(",");
    const snapshot = await pricesCache.get(key, PRICES_TTL_MS, async () => {
      const raw = await client.get(`${SIMPLE_PRICE_PATH}/${key}`, {
        include_24hr_price_change: true,
        include_24hr_vol: true,
        include_total_reserve_in_usd: true,
        include_market_cap: true,
      });
      return { prices: mapPrices(raw, addresses) };
    });
    return marketResponse(snapshot);
  }

  return {
    ...createDiscoverService({ client, now }),
    metrics: cacheOptions.metrics,
    prices,
    ohlcv: history.ohlcv,
    trades: createMarketTradesReader(client, now),
    priceAt: history.priceAt,
    fiat: createFiatReader(client, now),
    walletPnl: createWalletPnlReader(client, now),

    async token(address: unknown): Promise<MarketTokenResponse> {
      if (!isSolanaMint(address)) throw new MarketError("bad_request");
      const snapshot = await tokenCache.get(address, TOKEN_TTL_MS, async () => {
        const [raw, info] = await Promise.all([
          tokenData(address),
          optionalResource(client.get(`${SOLANA_PATH}/tokens/${address}/info`)),
        ]);
        const token = mapToken(raw, info, address, now());
        // A pool's change describes its base token. Use a mint quote when that change is unavailable.
        if (token.change24hPct === null) {
          const quote = await optionalResource(prices([address]));
          if (quote && !quote.stale) token.change24hPct = quote.prices[0]?.change24hPct ?? null;
        }
        return { token: { ...token, spark: await history.spark(address, token.topPool?.address ?? null) } };
      });
      return marketResponse(snapshot);
    },

    async safety(address: unknown): Promise<MarketSafetyResponse> {
      if (!isSolanaMint(address)) throw new MarketError("bad_request");
      const snapshot = await safetyCache.get(address, SAFETY_TTL_MS, async () => {
        const path = `${SOLANA_PATH}/tokens/${address}`;
        const [raw, info, holders] = await Promise.all([
          tokenData(address),
          optionalResource(client.get(`${path}/info`)),
          optionalResource(client.get(`${path}/top_holders`, { holders: SAFETY_HOLDER_LIMIT })),
        ]);
        return mapSafety(raw, info, holders, address, now());
      });
      return marketResponse(snapshot);
    },

    async search(input: unknown): Promise<MarketSearchResponse> {
      if (typeof input !== "string" || input.length > MAX_SEARCH_LENGTH || /\p{Cc}/u.test(input)) {
        throw new MarketError("bad_request");
      }
      const term = input.trim().replace(/^\$/, "").trim().replace(/\s+/gu, " ");
      if (!term) throw new MarketError("bad_request");
      const mint = isSolanaMint(term) ? term : null;
      const query = mint ?? term.toLowerCase();
      const key = `${mint ? "mint" : "text"}:${query}`;
      const snapshot = await searchCache.get(key, SEARCH_TTL_MS, async () => {
        const [raw, exact] = await Promise.all([
          client.get("/onchain/search/pools", { network: "solana", query, include: "base_token" }),
          mint ? optionalResource(tokenData(mint)) : null,
        ]);
        const results = mapSearch(raw);
        const match = mint && exact !== null ? mapExactToken(exact, mint) : null;
        return { results: match ? [match, ...results.filter((result) => result.address !== mint)] : results };
      });
      return marketResponse(snapshot);
    },
  };
}

export type MarketService = ReturnType<typeof createMarketService>;

let sharedMarket: MarketService | undefined;

/** Server-side consumers can use the same price, search and card caches as HTTP routes. */
export function getMarketService(): MarketService {
  return (sharedMarket ??= createMarketService());
}
