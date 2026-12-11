import type { MarketClient } from "../market/client";
import type { MarketPricesResponse } from "../market/contracts";
import { formatPriceUsd, formatSignedPercent } from "../market/format";
import { isSolanaAddress } from "../market/reference";
import { watchSymbol, type WatchedToken } from "../model/watch";

export const MAX_WIDGET_TOKENS = 4;

export interface WidgetWatchlist {
  tokens: readonly WatchedToken[];
  prices: MarketClient["prices"];
}

export function selectWidgetTokens(tokens: readonly WatchedToken[]): WatchedToken[] {
  const selected = new Map<string, WatchedToken>();
  for (const token of tokens) {
    if (isSolanaAddress(token.address) && !selected.has(token.address)) selected.set(token.address, token);
    if (selected.size === MAX_WIDGET_TOKENS) break;
  }
  return [...selected.values()];
}

function rowFor(token: WatchedToken, quote?: MarketPricesResponse["prices"][number]) {
  const change = Number(quote?.change24hPct);
  return {
    address: token.address,
    symbol: watchSymbol(token.symbol) ?? `${token.address.slice(0, 4)}…${token.address.slice(-4)}`,
    price: formatPriceUsd(quote?.priceUsd),
    change: formatSignedPercent(quote?.change24hPct),
    direction: change > 0 ? "up" as const : change < 0 ? "down" as const : "flat" as const,
  };
}

export interface WidgetData {
  rows: ReturnType<typeof rowFor>[];
  asOf: string | null;
  status: "ready" | "stale" | "setup" | "empty" | "error" | "loading";
}

/** Join by mint: the price response can arrive sorted or omit an unpriced token. */
export function widgetQuoteData(tokens: readonly WatchedToken[], quotes: MarketPricesResponse): WidgetData {
  const prices = new Map(quotes.prices.map((price) => [price.address, price]));
  return {
    rows: tokens.map((token) => rowFor(token, prices.get(token.address))),
    asOf: quotes.asOf,
    status: quotes.stale ? "stale" : "ready",
  };
}

export async function loadWidgetData(read: () => Promise<WidgetWatchlist | null>, signal: AbortSignal): Promise<WidgetData> {
  let tokens: WatchedToken[] = [];
  try {
    const source = await read();
    if (!source) return { rows: [], asOf: null, status: "setup" };
    tokens = selectWidgetTokens(source.tokens);
    if (!tokens.length) return { rows: [], asOf: null, status: "empty" };
    const quotes = await source.prices(tokens.map(({ address }) => address), signal);
    return widgetQuoteData(tokens, quotes);
  } catch {
    return { rows: tokens.map((token) => rowFor(token)), asOf: null, status: "error" };
  }
}
