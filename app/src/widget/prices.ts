import { readMarketPrices } from "../market/contracts";
import type { MarketClient } from "../market/client";
import type { Storage } from "../store/types";

// The Android headless worker gets 30s including cold start, the session challenge and drawing.
const PRICE_BUDGET_MS = 18_000;

async function fetchInBudget(fetchPrices: MarketClient["prices"], addresses: readonly string[], signal?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("Widget price read interrupted")), { once: true });
  });
  const timer = setTimeout(abort, PRICE_BUDGET_MS);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) abort();
    return await Promise.race([stopped, fetchPrices(addresses, controller.signal)]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** One last good batch per identity. Removed tokens never reappear in the widget. */
export function widgetPrices(
  storage: Pick<Storage, "getItem" | "setItem">, did: string, baseUrl: string, fetchPrices: MarketClient["prices"],
): MarketClient["prices"] {
  const key = `bond.widget.prices.${did}`;
  return async (addresses, signal) => {
    try {
      const quotes = await fetchInBudget(fetchPrices, addresses, signal);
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
