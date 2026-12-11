import type { MarketPriceEvent, MarketPricesResponse } from "./contracts";

/** Keep the timestamp of each displayed price when stream prices overlay a REST batch. */
export function watchQuotes(snapshot: MarketPricesResponse | undefined, ticks: Iterable<{ event: MarketPriceEvent }>) {
  const prices = new Map<string, { priceUsd: string; change24hPct: string | null; asOf: string }>();
  if (snapshot) {
    for (const price of snapshot.prices) prices.set(price.address, {
      priceUsd: price.priceUsd, change24hPct: price.change24hPct, asOf: snapshot.asOf,
    });
  }
  for (const { event } of ticks) {
    const previous = prices.get(event.address);
    if (!previous || event.at >= previous.asOf) {
      prices.set(event.address, { priceUsd: event.priceUsd, change24hPct: previous?.change24hPct ?? null, asOf: event.at });
    }
  }
  return {
    prices,
    // Stream events update the price alone. The 24h changes still come from the same REST snapshot.
    changeAsOf: snapshot?.prices.some(({ change24hPct }) => change24hPct !== null) ? snapshot.asOf : undefined,
  };
}
