import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { normalizePriceAddresses, type MarketClient } from "./client";
import type { MarketPriceEvent } from "./contracts";
import { useMarketPrices, useMarketSession } from "./hooks";

const STREAM_RETRY_MS = 30_000;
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

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => setForeground(state === "active"));
    return () => listener.remove();
  }, []);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const mints = key.split(",");
    const ticks = new Map<string, Tick>();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let freshness: ReturnType<typeof setTimeout> | undefined;
    const publish = (current: boolean) => setFeed({ client, key, ticks: new Map(ticks), current });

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
          ticks.set(event.address, { event, receivedAt: Date.now() });
          markFreshness();
        });
      } catch {
        // Polling remains available when the stream endpoint cannot be reached.
      }
      if (controller.signal.aborted) return;
      clearTimeout(freshness);
      publish(false);
      retry = setTimeout(() => void connect(), STREAM_RETRY_MS);
    }

    publish(false);
    void connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
      clearTimeout(freshness);
    };
  }, [active, client, key]);

  const live = active && feed?.client === client && feed.key === key ? feed : undefined;
  const quote = useMarketPrices(addresses, !live?.current, active);
  const prices = new Map<string, { priceUsd: string; change24hPct: string | null }>();
  for (const price of quote.data?.prices ?? []) prices.set(price.address, price);
  for (const { event } of live?.ticks.values() ?? []) {
    const snapshot = prices.get(event.address);
    if (!snapshot || !quote.data || event.at >= quote.data.asOf) {
      prices.set(event.address, { priceUsd: event.priceUsd, change24hPct: snapshot?.change24hPct ?? null });
    }
  }
  return {
    prices,
    pending: active && quote.isPending,
    paused: !live?.current && quote.isPaused,
    error: live?.current ? null : quote.error,
    stale: !live?.current && prices.size > 0 && (quote.data?.stale || quote.isError),
    refetch: active ? quote.refetch : undefined,
  };
}
