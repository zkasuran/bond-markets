import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import { useBond } from "../state/store";
import {
  createMarketClient, MarketClientError, marketUnixSeconds, normalizePriceAddresses, normalizeSearchTerm, type MarketClient,
} from "./client";
import { MARKET_SPARK_POINTS, MAX_PRICE_ADDRESSES, type MarketChartTimeframe, type MarketScreenPreset } from "./contracts";
import { isSolanaAddress } from "./reference";

const PRICE_FRESH_MS = 15_000;
const TOKEN_FRESH_MS = 60_000;
const SAFETY_FRESH_MS = 5 * 60_000;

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

function useMarketQuery<T>(
  key: readonly unknown[],
  staleTime: number,
  load: (client: MarketClient, signal: AbortSignal) => Promise<T>,
  enabled = true,
  refetchInterval: number | false = false,
) {
  const { client, baseUrl, did, ready } = useMarketSession();
  return useQuery({
    queryKey: ["market", baseUrl, did ?? null, ...key],
    queryFn: ({ signal }) => load(client, signal),
    enabled: ready && enabled,
    staleTime,
    refetchInterval,
    retry: (count, error) => count < 1 && error instanceof MarketClientError && error.retryable,
  });
}

export function useMarketPrices(addresses: readonly string[], refetchInterval: number | false = false) {
  const sorted = normalizePriceAddresses(addresses);
  const enabled = sorted.length > 0 && sorted.length <= MAX_PRICE_ADDRESSES && sorted.every(isSolanaAddress);
  return useMarketQuery(["prices", sorted], PRICE_FRESH_MS, (client, signal) => client.prices(sorted, signal), enabled, refetchInterval);
}

export function useMarketToken(address?: string | null) {
  const mint = address ?? "";
  return useMarketQuery(["token", mint], TOKEN_FRESH_MS, (client, signal) => client.token(mint, signal), isSolanaAddress(mint));
}

export function useMarketOhlcv(address: string | null, timeframe: MarketChartTimeframe, limit = MARKET_SPARK_POINTS) {
  const mint = address ?? "";
  return useMarketQuery(["ohlcv", mint, timeframe, limit], TOKEN_FRESH_MS,
    (client, signal) => client.ohlcv(mint, timeframe, limit, signal), isSolanaAddress(mint));
}

export function useMarketPriceAt(address: string | null, timestamp: number | string) {
  const mint = address ?? "";
  const seconds = marketUnixSeconds(timestamp);
  return useMarketQuery(["price-at", mint, seconds], SAFETY_FRESH_MS,
    (client, signal) => client.priceAt(mint, timestamp, signal), seconds !== null && isSolanaAddress(mint));
}

export function useMarketSafety(address?: string | null) {
  const mint = address ?? "";
  return useMarketQuery(["safety", mint], SAFETY_FRESH_MS, (client, signal) => client.safety(mint, signal), isSolanaAddress(mint));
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

export function useMarketStocks() {
  return useMarketQuery(["stocks"], SAFETY_FRESH_MS, (client, signal) => client.stocks(signal));
}
