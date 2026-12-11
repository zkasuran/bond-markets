import { useCallback, useMemo } from "react";
import { queryOptions, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import { useBond } from "../state/store";
import { isOffline } from "../utils/network-state";
import {
  createMarketClient, MarketClientError, marketUnixSeconds, normalizePriceAddresses, normalizeSearchTerm, type MarketClient,
} from "./client";
import { MARKET_SPARK_POINTS, MAX_PRICE_ADDRESSES, type MarketChartTimeframe, type MarketPrice, type MarketPricesResponse, type MarketScreenPreset } from "./contracts";
import { isSolanaAddress } from "./reference";

const PRICE_FRESH_MS = 15_000;
const TOKEN_FRESH_MS = 60_000;
const SAFETY_FRESH_MS = 5 * 60_000;
const RETRY_DELAY_MS = 1_000;
const RATE_LIMIT_POLL_MS = 60_000;

export function useMarketSession() {
  const baseUrl = bondGatewayBaseUrl();
  const did = useBond((state) => state.identity?.did);
  const secretKey = useBond((state) => state.secretKey);
  const client = useMemo(() => createMarketClient({
    baseUrl,
    signer: did && secretKey ? { did, secretKey } : null,
  }), [baseUrl, did, secretKey]);
  return { client, baseUrl, did, ready: Boolean(did && secretKey) };
}

type MarketSession = ReturnType<typeof useMarketSession>;
type MarketLoad<T> = (client: MarketClient, signal: AbortSignal) => Promise<T>;

function marketOptions<T>(session: MarketSession, key: readonly unknown[], staleTime: number, load: MarketLoad<T>, enabled: boolean) {
  return queryOptions({
    queryKey: ["market", session.baseUrl, session.did ?? null, ...key],
    queryFn: ({ signal }) => load(session.client, signal),
    enabled: session.ready && enabled,
    // Report a known device outage immediately. Otherwise honor the query client's pause state.
    networkMode: isOffline() ? "always" : "online",
    staleTime,
    retry: (count, error) => count < 1 && error instanceof MarketClientError && error.retryable,
    retryDelay: RETRY_DELAY_MS,
  });
}

function useMarketQuery<T>(key: readonly unknown[], staleTime: number, load: MarketLoad<T>, enabled = true, poll = false) {
  return useQuery({ ...marketOptions(useMarketSession(), key, staleTime, load, enabled), refetchInterval: poll ? staleTime : false });
}

function priceOptions(session: MarketSession, sorted: string[], poll: boolean, enabled = true) {
  const validAddresses = sorted.length > 0 && sorted.length <= MAX_PRICE_ADDRESSES && sorted.every(isSolanaAddress);
  return queryOptions({
    ...marketOptions(session, ["prices", sorted], PRICE_FRESH_MS, (client, signal) => client.prices(sorted, signal), enabled && validAddresses),
    refetchInterval: poll ? ({ state }) => state.data?.stale || (state.error instanceof MarketClientError && state.error.code === "rate_limited")
      ? RATE_LIMIT_POLL_MS : PRICE_FRESH_MS : false,
  });
}

export function useMarketPrices(addresses: readonly string[], poll = false, enabled = true) {
  return useQuery(priceOptions(useMarketSession(), normalizePriceAddresses(addresses), poll, enabled));
}

export interface VisibleMarketQuote {
  price?: MarketPrice;
  asOf?: string;
  stale: boolean;
  pending: boolean;
  error?: Error | null;
  retry: () => void;
}

/** One poll per visible set, split only at the server's per-request cap. */
export function useVisibleMarketPrices(addresses: readonly string[]) {
  const session = useMarketSession();
  const batches = useMemo(() => {
    const sorted = normalizePriceAddresses(addresses);
    const slices: string[][] = [];
    for (let i = 0; i < sorted.length; i += MAX_PRICE_ADDRESSES) slices.push(sorted.slice(i, i + MAX_PRICE_ADDRESSES));
    return slices;
  }, [addresses]);
  // A plain object lets React Query preserve each unchanged quote across batch results.
  const combine = useCallback((queries: UseQueryResult<MarketPricesResponse>[]) => {
    const quotes: Partial<Record<string, VisibleMarketQuote>> = {};
    batches.forEach((batch, i) => {
      const query = queries[i];
      const prices = new Map(query.data?.prices.map((price) => [price.address, price]));
      for (const mint of batch) quotes[mint] = {
        price: prices.get(mint), asOf: query.data?.asOf, stale: !!query.data?.stale || query.isError,
        pending: query.isPending, error: query.error, retry: query.refetch,
      };
    });
    return quotes;
  }, [batches]);
  return useQueries({ combine, queries: batches.map((batch) => priceOptions(session, batch, true)) });
}

export function useMarketFiat(currency: string, enabled = true) {
  return useMarketQuery(["fiat", currency], 20_000, (client, signal) => client.fiat(currency, signal), enabled);
}

export function useMarketToken(address?: string | null, poll = false) {
  const mint = address ?? "";
  return useMarketQuery(["token", mint], TOKEN_FRESH_MS, (client, signal) => client.token(mint, signal), isSolanaAddress(mint), poll);
}

export function useMarketOhlcv(address: string | null, timeframe: MarketChartTimeframe, limit = MARKET_SPARK_POINTS) {
  const mint = address ?? "";
  return useMarketQuery(["ohlcv", mint, timeframe, limit], TOKEN_FRESH_MS,
    (client, signal) => client.ohlcv(mint, timeframe, limit, signal), isSolanaAddress(mint));
}

export function useMarketTrades(address: string) {
  return useMarketQuery(["trades", address], PRICE_FRESH_MS, (client, signal) => client.trades(address, signal), isSolanaAddress(address));
}

export function useMarketPriceAt(address: string | null, timestamp: number | string) {
  const mint = address ?? "";
  const seconds = marketUnixSeconds(timestamp);
  return useMarketQuery(["price-at", mint, seconds], SAFETY_FRESH_MS,
    (client, signal) => client.priceAt(mint, timestamp, signal), seconds !== null && isSolanaAddress(mint));
}

export function useMarketSafety(address?: string | null, poll = false) {
  const mint = address ?? "";
  return useMarketQuery(["safety", mint], SAFETY_FRESH_MS, (client, signal) => client.safety(mint, signal), isSolanaAddress(mint), poll);
}

export function useMarketWalletPnl(address?: string | null, { recheck = false } = {}) {
  const wallet = address ?? "";
  // Receipts always ask Bond to check again. The address report can reuse a recent result.
  return useMarketQuery(["wallet-pnl", wallet], recheck ? 0 : TOKEN_FRESH_MS,
    (client, signal) => client.walletPnl(wallet, signal), isSolanaAddress(wallet));
}

export function useMarketSearch(query: string) {
  const term = normalizeSearchTerm(query);
  return useMarketQuery(["search", term], TOKEN_FRESH_MS, (client, signal) => client.search(term, signal), !!term);
}

export function useMarketPoolToken(address?: string | null) {
  const pool = address ?? "";
  return useMarketQuery(["pool", pool], TOKEN_FRESH_MS, (client, signal) => client.resolvePool(pool, signal), isSolanaAddress(pool));
}

export function useMarketTrending(enabled = true) {
  return useMarketQuery(["trending"], TOKEN_FRESH_MS, (client, signal) => client.trending(signal), enabled);
}

export function useMarketNewPools(enabled = true) {
  return useMarketQuery(["new"], TOKEN_FRESH_MS, (client, signal) => client.newPools(signal), enabled);
}

export function useMarketScreen(preset: MarketScreenPreset, enabled = true) {
  return useMarketQuery(["screen", preset], TOKEN_FRESH_MS, (client, signal) => client.screen(preset, signal), enabled);
}

export function useMarketStocks(enabled = true) {
  return useMarketQuery(["stocks"], SAFETY_FRESH_MS, (client, signal) => client.stocks(signal), enabled);
}
