import { readMarketPrices } from "../market/contracts";
import type { MarketClient } from "../market/client";
import type { Storage } from "../store/types";

/** One last good batch per identity. Removed tokens never reappear in the widget. */
export function widgetPrices(
  storage: Pick<Storage, "getItem" | "setItem">, did: string, baseUrl: string, fetchPrices: MarketClient["prices"],
): MarketClient["prices"] {
  const key = `bond.widget.prices.${did}`;
  return async (addresses, signal) => {
    try {
      const quotes = await fetchPrices(addresses, signal);
      if (!signal?.aborted) await storage.setItem(key, { baseUrl, quotes }).catch(() => undefined);
      return quotes;
    } catch (error) {
      if (signal?.aborted) throw error;
      const saved = await storage.getItem<{ baseUrl: string; quotes: unknown }>(key);
      if (saved?.baseUrl !== baseUrl) throw error;
      const quotes = readMarketPrices(saved.quotes);
      const prices = quotes.prices.filter(({ address }) => addresses.includes(address));
      if (!prices.length) throw error;
      return { ...quotes, prices, stale: true };
    }
  };
}
