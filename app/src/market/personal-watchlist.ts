import type { Storage } from "../store/types";
import type { WatchedToken, WatchPayload } from "../model/watch";
import { watchSymbol } from "../model/watch";
import { MAX_PRICE_ADDRESSES } from "./contracts";
import { isSolanaAddress } from "./reference";

export const PERSONAL_WATCHLIST_KEY = "bond.market.watchlist";
export const MAX_PERSONAL_WATCHES = MAX_PRICE_ADDRESSES;

export async function readPersonalWatchlist(storage: Pick<Storage, "getItem">): Promise<WatchedToken[]> {
  const saved = await storage.getItem(PERSONAL_WATCHLIST_KEY);
  if (!Array.isArray(saved)) return [];
  const entries = new Map<string, WatchedToken>();
  for (const value of saved.slice(0, MAX_PERSONAL_WATCHES)) {
    if (!value || typeof value !== "object") continue;
    const { address, symbol } = value as Partial<WatchedToken>;
    if (!isSolanaAddress(address) || entries.has(address)) continue;
    entries.set(address, { address, symbol: watchSymbol(symbol) });
  }
  return [...entries.values()];
}

export function updatePersonalWatchlist(entries: WatchedToken[], change: WatchPayload): WatchedToken[] {
  if (change.action === "remove") return entries.filter(({ address }) => address !== change.address);
  if (entries.some(({ address }) => address === change.address)) return entries;
  if (entries.length >= MAX_PERSONAL_WATCHES) throw new Error("Remove a token before adding another to your watchlist.");
  return [...entries, { address: change.address, symbol: change.symbol }];
}
