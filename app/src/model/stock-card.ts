import { readStockQuote, type MarketMeta, type MarketStock } from "../market/contracts";

/** A single venue's quote and its underlying at the time the sender saw them. */
export type StockCardPayload = ReturnType<typeof readStockQuote>;

export function stockCardSnapshot(
  { id, name, symbol, assetType, referenceUnit, referencePriceUsd }: MarketStock,
  market: MarketStock["markets"][number],
  { asOf, stale, attribution }: Pick<MarketMeta, "asOf" | "stale" | "attribution">,
): StockCardPayload {
  return { id, name, symbol, assetType, referenceUnit, referencePriceUsd, market, asOf, stale, attribution };
}

export function isStockCardPayload(value: unknown): value is StockCardPayload {
  try {
    const quote = readStockQuote(value);
    return quote.referenceUnit === (quote.assetType === "stock" ? "share" : "troy_ounce")
      && !quote.market.priceUsd.startsWith("-") && !quote.referencePriceUsd?.startsWith("-");
  } catch {
    return false;
  }
}
