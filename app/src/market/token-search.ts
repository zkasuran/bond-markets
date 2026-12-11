import { useEffect, useState } from "react";
import type { MarketSearchResult } from "./contracts";
import { useMarketPoolToken, useMarketSearch } from "./hooks";
import type { TokenReference } from "./reference";

export type SuggestedToken = Pick<MarketSearchResult, "address" | "symbol" | "name">;

export function useSettledMarketTerm(term: string | null) {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(term), 250);
    return () => clearTimeout(timer);
  }, [term]);
  return term === settled ? term : null;
}

/** Exact tickers first, then prefix matches in the provider's order. Keep distinct mints. */
export function cashtagMatches<T extends SuggestedToken>(tokens: readonly T[], prefix: string): T[] {
  const matches = tokens.filter(({ symbol }) => symbol?.toUpperCase().startsWith(prefix));
  const exact = matches.filter(({ symbol }) => symbol?.toUpperCase() === prefix);
  const byMint = new Map<string, T>();
  for (const token of [...exact, ...matches]) {
    if (!byMint.has(token.address)) byMint.set(token.address, token);
  }
  return [...byMint.values()];
}

export function useTokenLookup(reference?: TokenReference) {
  const symbol = reference?.kind === "symbol" ? reference.symbol : null;
  const settled = useSettledMarketTerm(symbol);
  const search = useMarketSearch(settled ?? "");
  const pool = useMarketPoolToken(reference?.kind === "pool" ? reference.address : null);
  const matches = symbol && settled === symbol && search.data
    ? cashtagMatches(search.data.results, symbol).filter((t) => t.symbol?.toUpperCase() === symbol) : [];
  const mint = reference?.kind === "mint" ? reference.address : reference?.kind === "pool" ? pool.data?.address
    : matches.length === 1 ? matches[0].address : undefined;
  const query = reference?.kind === "pool" ? pool : search;
  let hint = query.error?.message;
  if (!hint && matches.length > 1) hint = `Several mints use $${symbol}. Choose a mint or paste its address.`;
  if (!hint && reference && !mint && query.isSuccess) hint = "Token not found. Check the symbol or mint.";
  return { mint, matches, matchAsOf: search.data?.asOf, hint, retry: () => void query.refetch() };
}
