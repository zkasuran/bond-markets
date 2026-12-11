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
  /** Prices observed over a room move, oldest first. The last sample is the snapshot price. */
  snapshotSpark?: string[];
}

function isPrice(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && /^\d+(?:\.\d+)?$/.test(value) && value === value.trim();
}

export function isTokenCardPayload(value: unknown): value is TokenCardPayload {
  if (!value || typeof value !== "object") return false;
  const { address, symbol, snapshotPriceUsd, snapshotAt, body, mentions, snapshotSpark } = value as Partial<TokenCardPayload>;
  return isSolanaAddress(address)
    && typeof symbol === "string" && symbol.length <= 128 && symbol.trim().length > 0 && !/\p{Cc}/u.test(symbol)
    && isPrice(snapshotPriceUsd)
    && (snapshotSpark === undefined || (Array.isArray(snapshotSpark) && snapshotSpark.length >= 2 && snapshotSpark.length <= 24
      && snapshotSpark.every(isPrice) && snapshotSpark[snapshotSpark.length - 1] === snapshotPriceUsd))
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
