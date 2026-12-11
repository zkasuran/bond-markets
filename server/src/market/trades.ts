import { MarketCache } from "./cache.js";
import { getMarketMetrics, MarketError, type MarketReader } from "./client.js";
import { decimal, isSolanaMint, isoTimestamp, label, marketResponse, object } from "./shape.js";
import type { MarketResponse } from "./types.js";

const RECENT_TRADES = 10;
const MAX_UPSTREAM_TRADES = 300;
const TRADES_TTL_MS = 15_000;

interface MarketTrade {
  id: string;
  side: "buy" | "sell";
  volumeUsd: string;
  tradedAt: string;
}

type MarketTrades = { address: string; trades: MarketTrade[] };

function readTrades(raw: unknown, address: string): MarketTrade[] {
  const data = object(raw)?.data;
  if (!Array.isArray(data) || data.length > MAX_UPSTREAM_TRADES) throw new MarketError("upstream");
  const trades = new Map<string, MarketTrade>();
  for (const value of data) {
    const row = object(value);
    const id = label(row?.id);
    const attrs = object(row?.attributes);
    if (row?.type !== "trade" || !id || !attrs || trades.has(id) || attrs.is_anomalous === true) continue;
    const { from_token_address: from, to_token_address: to } = attrs;
    if (!isSolanaMint(from) || !isSolanaMint(to) || (from === address) === (to === address)) continue;
    const tradedAt = isoTimestamp(attrs.block_timestamp);
    const volumeUsd = decimal(attrs.volume_in_usd);
    if (tradedAt === null || volumeUsd === null) continue;
    // A pool's base-side label can differ from the requested token's side.
    trades.set(id, { id, side: to === address ? "buy" : "sell", volumeUsd, tradedAt });
  }
  if (data.length > 0 && trades.size === 0) throw new MarketError("upstream");
  return [...trades.values()].sort((a, b) => b.tradedAt.localeCompare(a.tradedAt)).slice(0, RECENT_TRADES);
}

export function createMarketTradesReader(client: MarketReader, now: () => number) {
  const cache = new MarketCache<MarketTrades>({ now, metrics: getMarketMetrics(client) });
  return async (address: unknown): Promise<MarketResponse<MarketTrades>> => {
    if (!isSolanaMint(address)) throw new MarketError("bad_request");
    const snapshot = await cache.get(address, TRADES_TTL_MS, async () => {
      const raw = await client.get(`/onchain/networks/solana/tokens/${address}/trades`, { per_page: RECENT_TRADES });
      return { address, trades: readTrades(raw, address) };
    });
    return marketResponse(snapshot);
  };
}
