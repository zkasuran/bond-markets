import { MarketCache } from "./cache.js";
import { getMarketMetrics, MarketError, type MarketReader, type CoingeckoQuery } from "./client.js";
import type {
  MarketDiscoverPool,
  MarketPoolListResponse,
  MarketScreenPreset,
  MarketScreenResponse,
  MarketStock,
  MarketStocksResponse,
} from "./discover-types.js";
import { mapDiscoverPools, marketResponse } from "./shape.js";
import { loadSolanaStocks } from "./stocks.js";

const SOLANA_PATH = "/onchain/networks/solana";
const POOLS_TTL_MS = 60_000;
const STOCKS_TTL_MS = 10 * 60_000;

const SCREEN_PRESETS: Record<MarketScreenPreset, CoingeckoQuery> = {
  liquid_movers: {
    sort: "h24_price_change_percentage_desc",
    reserve_in_usd_min: 100_000,
    price_change_percentage_min: 5,
    price_change_percentage_duration: "24h",
  },
  fresh_but_liquid: {
    sort: "pool_created_at_desc",
    reserve_in_usd_min: 25_000,
    pool_created_hour_max: 24,
  },
  big_volume: {
    sort: "h24_volume_usd_desc",
    reserve_in_usd_min: 100_000,
  },
};

function isScreenPreset(value: unknown): value is MarketScreenPreset {
  return typeof value === "string" && Object.hasOwn(SCREEN_PRESETS, value);
}

export function createDiscoverService({ client, now }: { client: MarketReader; now: () => number }) {
  const cacheOptions = { now, metrics: getMarketMetrics(client), optionalRefresh: true };
  const poolCache = new MarketCache<{ pools: MarketDiscoverPool[] }>(cacheOptions);
  const stocksCache = new MarketCache<{ stocks: MarketStock[] }>(cacheOptions);

  async function poolList(key: string, path: string, query: CoingeckoQuery): Promise<MarketPoolListResponse> {
    const snapshot = await poolCache.get(key, POOLS_TTL_MS, async () => {
      const raw = await client.get(path, { ...query, include: "base_token" });
      return { pools: mapDiscoverPools(raw, now()) };
    });
    return marketResponse(snapshot);
  }

  return {
    trending: () => poolList("trending", `${SOLANA_PATH}/trending_pools`, { duration: "1h" }),
    newPools: () => poolList("new", `${SOLANA_PATH}/new_pools`, {}),

    async screen(preset: unknown): Promise<MarketScreenResponse> {
      if (!isScreenPreset(preset)) throw new MarketError("bad_request");
      const list = await poolList(`screen:${preset}`, "/onchain/pools/megafilter", {
        networks: "solana",
        ...SCREEN_PRESETS[preset],
      });
      return { ...list, preset };
    },

    async stocks(): Promise<MarketStocksResponse> {
      const snapshot = await stocksCache.get("stocks", STOCKS_TTL_MS, async () => ({
        stocks: await loadSolanaStocks(client),
      }));
      return marketResponse(snapshot);
    },
  };
}
