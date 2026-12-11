import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { isOffline, onNetworkChange } from "@/utils/network-state";
import { normalizePriceAddresses, type MarketClient } from "./client";
import type { MarketPriceEvent } from "./contracts";
import { useMarketPrices, useMarketSession } from "./hooks";

const STREAM_RETRY_MS = 30_000;
const MAX_STREAM_RETRY_MS = 120_000;
const QUOTE_SILENCE_MS = 45_000;

interface Tick {
  event: MarketPriceEvent;
  receivedAt: number;
}

interface Feed {
  client: MarketClient;
  key: string;
  ticks: ReadonlyMap<string, Tick>;
  current: boolean;
}

export function useWatchPrices(addresses: readonly string[], visible: boolean) {
  const { client, ready } = useMarketSession();
  const [foreground, setForeground] = useState(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  const [feed, setFeed] = useState<Feed>();
  const key = normalizePriceAddresses(addresses).join(",");
  const active = visible && foreground && ready && key.length > 0;
  const offline = useSyncExternalStore(onNetworkChange, isOffline, () => false);

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => setForeground(state === "active"));
    return () => listener.remove();
  }, []);

  useEffect(() => {
    if (!active || offline) return;
    const controller = new AbortController();
    const mints = key.split(",");
    const ticks = new Map<string, Tick>();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = STREAM_RETRY_MS;
    let freshness: ReturnType<typeof setTimeout> | undefined;
    const publish = (current: boolean) => {
      const snapshot = new Map(ticks);
      setFeed((previous) => {
        // A reconnect can fill one mint at a time or replay a quote older than the one we kept.
        const latest = new Map(previous?.client === client && previous.key === key ? previous.ticks : undefined);
        let upToDate = current;
        for (const [mint, tick] of snapshot) {
          const cached = latest.get(mint);
          if (cached && cached.event.at > tick.event.at) upToDate = false;
          else latest.set(mint, tick);
        }
        return { client, key, ticks: latest, current: upToDate };
      });
    };

    function markFreshness() {
      clearTimeout(freshness);
      const oldest = Math.min(...mints.map((mint) => ticks.get(mint)?.receivedAt ?? -Infinity));
      const remaining = oldest + QUOTE_SILENCE_MS - Date.now();
      publish(remaining > 0);
      if (remaining > 0) freshness = setTimeout(markFreshness, remaining);
    }

    async function connect() {
      try {
        await client.streamPrices(mints, controller.signal, (event) => {
          const previous = ticks.get(event.address);
          if (previous && (event.at < previous.event.at || (event.at === previous.event.at && event.priceUsd === previous.event.priceUsd))) return;
          retryDelay = STREAM_RETRY_MS;
          ticks.set(event.address, { event, receivedAt: Date.now() });
          markFreshness();
        });
      } catch {
        // Polling remains available when the stream endpoint cannot be reached.
      }
      if (controller.signal.aborted) return;
      clearTimeout(freshness);
      publish(false);
      retry = setTimeout(() => void connect(), retryDelay);
      retryDelay = Math.min(retryDelay * 2, MAX_STREAM_RETRY_MS);
    }

    publish(false);
    void connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
      clearTimeout(freshness);
    };
  }, [active, client, key, offline]);

  const live = active && feed?.client === client && feed.key === key ? feed : undefined;
  const streaming = !offline && !!live?.current;
  const quote = useMarketPrices(addresses, !streaming && active, active);
  const prices = new Map<string, { priceUsd: string; change24hPct: string | null; cachedAsOf?: string }>();
  const batch = quote.data;
  if (batch) {
    const cachedAsOf = batch.stale || quote.error || quote.isPaused || offline ? batch.asOf : undefined;
    for (const price of batch.prices) prices.set(price.address, { ...price, cachedAsOf });
  }
  for (const { event } of live?.ticks.values() ?? []) {
    const snapshot = prices.get(event.address);
    if (!snapshot || !quote.data || event.at >= quote.data.asOf) {
      prices.set(event.address, { priceUsd: event.priceUsd, change24hPct: snapshot?.change24hPct ?? null,
        cachedAsOf: streaming ? undefined : event.at });
    }
  }
  return {
    prices,
    pending: active && quote.isPending,
    paused: !streaming && quote.isPaused,
    error: streaming ? null : quote.error,
    stale: !streaming && [...prices.values()].some((price) => !!price.cachedAsOf),
    refetch: active ? quote.refetch : undefined,
  };
}
