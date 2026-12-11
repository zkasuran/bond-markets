import { isSolanaAddress } from "../market/reference";
import type { MarketTokenResponse } from "../market/contracts";

/** The quote the sender saw. Live prices never replace these signed fields. */
export interface TokenCardSnapshot {
  address: string;
  symbol: string;
  snapshotPriceUsd: string;
  snapshotAt: string;
}

export interface TokenCardPayload extends TokenCardSnapshot {
  body?: string;
  mentions?: string[];
}

export function isTokenCardPayload(value: unknown): value is TokenCardPayload {
  if (!value || typeof value !== "object") return false;
  const { address, symbol, snapshotPriceUsd, snapshotAt, body, mentions } = value as Partial<TokenCardPayload>;
  return isSolanaAddress(address)
    && typeof symbol === "string" && symbol.length <= 128 && symbol.trim().length > 0 && !/\p{Cc}/u.test(symbol)
    && typeof snapshotPriceUsd === "string" && snapshotPriceUsd.length <= 256
    && /^\d+(?:\.\d+)?$/.test(snapshotPriceUsd) && snapshotPriceUsd === snapshotPriceUsd.trim()
    && typeof snapshotAt === "string" && snapshotAt.length === 24 && Number.isFinite(Date.parse(snapshotAt))
    && new Date(snapshotAt).toISOString() === snapshotAt
    && (body === undefined || typeof body === "string")
    && (mentions === undefined || (Array.isArray(mentions) && mentions.every((did) => typeof did === "string")));
}

export function tokenCardSnapshot(quote: MarketTokenResponse): TokenCardSnapshot | null {
  const { address, symbol, priceUsd } = quote.token;
  const snapshot = { address, symbol, snapshotPriceUsd: priceUsd, snapshotAt: quote.asOf };
  return !quote.stale && isTokenCardPayload(snapshot) ? snapshot : null;
}
