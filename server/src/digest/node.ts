import { randomUUID } from "node:crypto";
import type { AlertNode } from "../alerts/node.js";
import { callReturn, maturity, percent } from "../calls/score.js";
import type { StoredCall } from "../calls/store.js";
import type { MarketPoolListResponse } from "../market/discover-types.js";
import { MARKET_ATTRIBUTION, type MarketPricesResponse } from "../market/types.js";
import { roomNodeId, serverRoomAuthor } from "../rooms/signed-node.js";

const MAX_ACTIVITY_ROWS = 5;

function watchedMoves(watched: { address: string; symbol: string | null }[], quote: MarketPricesResponse | null, total: number) {
  const prices = new Map(quote?.prices.map((price) => [price.address, price]));
  return {
    total,
    asOf: quote?.asOf ?? null,
    tokens: watched.map((token) => ({ ...token, priceUsd: prices.get(token.address)?.priceUsd ?? null,
      change24hPct: prices.get(token.address)?.change24hPct ?? null })),
  };
}

function callPreview({ call, entry, signature, blockTime }: StoredCall) {
  return { signature, token: call.token, caller: call.caller, direction: call.direction, horizon: call.horizon,
    openedAt: new Date(blockTime * 1_000).toISOString(), entryPriceUsd: entry.priceUsd };
}

function callsDuring(rows: StoredCall[], since: number, now: number) {
  const opened = rows.filter(({ blockTime }) => blockTime * 1_000 > since && blockTime * 1_000 <= now)
    .sort((a, b) => b.blockTime - a.blockTime);
  // Earlier call records did not record settlement time. Their verified horizon supplies the date.
  const resolved = rows.flatMap((row) => {
    const resolvedAt = row.settledAt ?? maturity(row) * 1_000;
    if (!row.exit || resolvedAt <= since || resolvedAt > now) return [];
    return [{ ...callPreview(row), resolvedAt: new Date(resolvedAt).toISOString(), exitPriceUsd: row.exit.priceUsd,
      returnPct: percent(callReturn(row.entry.priceUsd, row.exit.priceUsd, row.call.direction)) }];
  }).sort((a, b) => b.resolvedAt.localeCompare(a.resolvedAt));
  return {
    openedCount: opened.length, resolvedCount: resolved.length,
    pendingCount: rows.filter((row) => !row.exit && maturity(row) * 1_000 <= now).length,
    opened: opened.slice(0, MAX_ACTIVITY_ROWS).map(callPreview), resolved: resolved.slice(0, MAX_ACTIVITY_ROWS),
  };
}

function topPool(trending: MarketPoolListResponse | null) {
  const pool = trending?.pools[0];
  return trending && pool ? { pool: pool.address, name: pool.name, token: pool.baseToken.address,
    symbol: pool.baseToken.symbol, priceUsd: pool.priceUsd, change24hPct: pool.change24hPct,
    liquidityUsd: pool.liquidityUsd, asOf: trending.asOf } : null;
}

interface DigestInput {
  day: string;
  timeZone: string;
  since: number;
  now: number;
  watched: Parameters<typeof watchedMoves>[0];
  watchedCount: number;
  quote: MarketPricesResponse | null;
  calls: StoredCall[];
  alerts: AlertNode[];
  trending: MarketPoolListResponse | null;
}

export function digestPayload({ day, timeZone, since, now, watched, watchedCount, quote, calls, alerts, trending }: DigestInput) {
  const fired = alerts.filter(({ createdAt }) => Date.parse(createdAt) > since && Date.parse(createdAt) <= now)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    day, timeZone, since: new Date(since).toISOString(), until: new Date(now).toISOString(),
    watch: watchedMoves(watched, quote, watchedCount),
    calls: callsDuring(calls, since, now),
    alerts: { count: fired.length, fired: fired.slice(0, MAX_ACTIVITY_ROWS).map(({ id, createdAt, payload }) => ({ id, createdAt, payload })) },
    trending: topPool(trending),
    attribution: MARKET_ATTRIBUTION,
  };
}

export function createDigestSigner() {
  const signNode = serverRoomAuthor("Scout", "bond:scout:digest:ed25519:v1");
  return (roomId: string, lamport: number, now: number, payload: ReturnType<typeof digestPayload>) => signNode({
    id: roomNodeId(now, randomUUID()), roomId, parentId: null, lamport, createdAt: payload.until,
    type: "room_digest" as const, payload,
  });
}

export type DigestNode = ReturnType<ReturnType<typeof createDigestSigner>>;
