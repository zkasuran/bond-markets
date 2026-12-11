import { MarketCache } from "./cache.js";
import { MAX_CANDLES, MAX_UNIX_SECONDS, parseCandles, type Candle } from "./candles.js";
import { getCoingeckoClient, getMarketMetrics, MarketError, type MarketReader } from "./client.js";
import { isSolanaMint, mapExactToken, marketResponse } from "./shape.js";
import type { MarketResponse } from "./types.js";

const SOLANA = "/onchain/networks/solana";
const HISTORY_TTL_MS = 30_000;
const SPARK_POINTS = 48;
const intervals = {
  "1m": { unit: "minute", aggregate: 1, seconds: 60 },
  "5m": { unit: "minute", aggregate: 5, seconds: 300 },
  "15m": { unit: "minute", aggregate: 15, seconds: 900 },
  "1h": { unit: "hour", aggregate: 1, seconds: 3_600 },
  "4h": { unit: "hour", aggregate: 4, seconds: 14_400 },
  "1d": { unit: "day", aggregate: 1, seconds: 86_400 },
} as const;

type ChartTimeframe = "15m" | "1h" | "4h" | "1d";
interface Chart { address: string; tf: ChartTimeframe; candles: Candle[] }
export type OhlcvResponse = MarketResponse<Chart>;
export interface PriceAt {
  priceUsd: string;
  /** Start of the closed candle in UTC. */
  at: string;
  tf: "1m" | "5m" | "15m";
  poolAddress: string;
}

function unixSeconds(input: unknown): number {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(input)) {
    const ms = Date.parse(input);
    if (ms >= 0 && new Date(ms).toISOString().slice(0, 19) === input.slice(0, 19)) return Math.floor(ms / 1_000);
  }
  const ts = typeof input === "string" && /^\d{1,12}$/.test(input) ? Number(input) : input;
  if (typeof ts !== "number" || !Number.isSafeInteger(ts) || ts < 0 || ts > MAX_UNIX_SECONDS) throw new MarketError("bad_request");
  return ts;
}

export function createMarketHistory(client: MarketReader, now: () => number) {
  const cacheOptions = { now, metrics: getMarketMetrics(client) };
  const charts = new MarketCache<Chart>(cacheOptions);
  const pools = new MarketCache<string | null>(cacheOptions);
  const quotes = new MarketCache<PriceAt>(cacheOptions);

  async function topPool(address: string): Promise<string | null> {
    const pool = await pools.get(address, HISTORY_TTL_MS, async () => {
      const raw = await client.get(`${SOLANA}/tokens/${address}`, { include: "top_pools" });
      return mapExactToken(raw, address)?.poolAddress ?? null;
    });
    return pool.value;
  }

  async function readCandles(address: string, tf: keyof typeof intervals, limit: number, pool?: string, before?: number) {
    const { unit, aggregate, seconds } = intervals[tf];
    const resource = pool ? `pools/${pool}` : `tokens/${address}`;
    try {
      const raw = await client.get(`${SOLANA}/${resource}/ohlcv/${unit}`, {
        aggregate, limit, currency: "usd", token: pool ? address : undefined, before_timestamp: before,
      }, "source");
      return parseCandles(raw, address, seconds);
    } catch (error) {
      if (error instanceof MarketError && error.code === "not_found") return [];
      throw error;
    }
  }

  async function chart(address: string, tf: ChartTimeframe, limit: number, knownPool?: string | null): Promise<OhlcvResponse> {
    const snapshot = await charts.get(`${address}:${tf}:${limit}`, HISTORY_TTL_MS, async () => {
      let primaryError: MarketError | undefined;
      let candles: Candle[] = [];
      try {
        candles = await readCandles(address, tf, limit);
      } catch (error) {
        if (!(error instanceof MarketError) || (error.code !== "upstream" && error.code !== "timeout")) throw error;
        primaryError = error;
      }
      if (!candles.length) {
        const pool = knownPool === undefined ? await topPool(address) : knownPool;
        if (pool) candles = await readCandles(address, tf, limit, pool);
        if (!candles.length && primaryError) throw primaryError;
      }
      return { address, tf, candles: candles.slice(-limit) };
    });
    return marketResponse(snapshot);
  }

  return {
    async ohlcv(address: unknown, tf: unknown = "1h", input: unknown = SPARK_POINTS): Promise<OhlcvResponse> {
      if (!isSolanaMint(address) || (tf !== "15m" && tf !== "1h" && tf !== "4h" && tf !== "1d")) throw new MarketError("bad_request");
      const limit = typeof input === "string" && /^\d{1,4}$/.test(input) ? Number(input) : input;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_CANDLES) throw new MarketError("bad_request");
      return chart(address, tf, limit);
    },

    async spark(address: string, pool: string | null): Promise<string[]> {
      try {
        const history = await chart(address, "1h", SPARK_POINTS, pool);
        return history.stale ? [] : history.candles.map((candle) => candle[4]);
      } catch (error) {
        if (error instanceof MarketError) return []; // The live card can still show its quote.
        throw error;
      }
    },

    async priceAt(address: unknown, input: unknown): Promise<PriceAt> {
      if (!isSolanaMint(address)) throw new MarketError("bad_request");
      const ts = unixSeconds(input);
      const minute = ts - ts % 60;
      if (minute + 60 > Math.floor(now() / 1_000)) throw new MarketError("no_candle");
      try {
        const pool = await topPool(address);
        if (!pool) throw new MarketError("no_candle");
        const quote = await quotes.get(`${address}:${pool}:${minute}`, HISTORY_TTL_MS, async () => {
          for (const tf of ["1m", "5m", "15m"] as const) {
            const { seconds } = intervals[tf];
            const start = ts - ts % seconds;
            if (start + seconds > Math.floor(now() / 1_000)) break;
            // The provider's inclusive cursor jumps straight to the target bucket. No-trade buckets are skipped.
            const page = await readCandles(address, tf, 1, pool, ts);
            const candle = page.find(([t]) => t === start);
            if (candle) return { priceUsd: candle[4], at: new Date(start * 1_000).toISOString(), tf, poolAddress: pool };
          }
          throw new MarketError("no_candle");
        });
        return quote.value;
      } catch (error) {
        if (error instanceof MarketError && error.code === "not_found") throw new MarketError("no_candle");
        throw error;
      }
    },
  };
}

let sharedHistory: ReturnType<typeof createMarketHistory> | undefined;
export function getMarketHistory() {
  return (sharedHistory ??= createMarketHistory(getCoingeckoClient(), Date.now));
}

/** Price a Solana block time (Unix seconds or UTC ISO timestamp) through the same cache as HTTP. */
export function priceAt(address: string, ts: number | string): Promise<PriceAt> {
  return getMarketHistory().priceAt(address, ts);
}
