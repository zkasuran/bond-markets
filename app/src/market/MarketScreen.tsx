import { useIsFocused, useRouter } from "expo-router";
import { onlineManager } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { ScanButton } from "@/scan/ScanButton";
import { SKR_MINT } from "@/solana/config";
import { useBond } from "@/state/store";
import { watchSymbol } from "@/model/watch";
import { useTokens } from "@/theme";
import { MarketSearchInput, useMarketTabSearch } from "./MarketSearch";
import { MarketTokenList, type MarketSection } from "./MarketTokenList";
import { marketTokenLabel, MarketTokenRow, type MarketRowToken } from "./MarketTokenRow";
import { MarketDiscovery, useMarketDiscovery } from "./MarketDiscovery";
import { ShareTokenSheet } from "./ShareTokenSheet";
import { SkrMarketCard } from "./SkrMarketCard";
import { StocksOnSolana } from "./StocksOnSolana";
import { useMarketToken } from "./hooks";
import { useReduceMotion } from "@/components/motion/MotionPreferences";
import { useWatchPrices } from "./use-watch-prices";

export default function MarketScreen() {
  const router = useRouter();
  const { c, space } = useTokens();
  const focused = useIsFocused();
  const watched = useBond((s) => s.personalWatchlist);
  const setWatch = useBond((s) => s.setPersonalWatch);
  const [shared, setShared] = useState<MarketRowToken>();
  const [watchError, setWatchError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlight = useRef(false);
  const mints = watched.map(({ address }) => address);
  const quotes = useWatchPrices(mints, focused);
  const skrQuote = useMarketToken(SKR_MINT, focused);
  const search = useMarketTabSearch();
  const discovery = useMarketDiscovery();
  const reducedMotion = useReduceMotion();
  const paused = quotes.paused || search.query.isPaused || discovery.query.isPaused || skrQuote.isPaused;

  async function refresh() {
    if (refreshInFlight.current || !onlineManager.isOnline()) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    const options = { cancelRefetch: false };
    try {
      const activeQueries = [search.query, discovery.query, skrQuote].filter((query) => query.isEnabled);
      await Promise.all([quotes.refetch?.(options), ...activeQueries.map((query) => query.refetch(options))]);
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
    }
  }

  function renderRow(token: MarketRowToken, cachedAsOf?: string) {
    const saved = mints.includes(token.address);
    const label = marketTokenLabel(token);
    return (
      <MarketTokenRow token={token} cachedAsOf={cachedAsOf} onShare={setShared} reducedMotion={reducedMotion || !focused} action={{
        icon: saved ? "star" : "star-outline",
        label: saved ? `Remove ${label} from your watchlist` : `Add ${label} to your watchlist`,
        onPress: () => {
          setWatchError(undefined);
          const change = saved ? { action: "remove" as const, address: token.address }
            : { action: "add" as const, address: token.address, symbol: watchSymbol(token.symbol) };
          void setWatch(change).catch((error: unknown) => {
            setWatchError(error instanceof Error ? error.message : "Could not save the watchlist. Try again.");
          });
        },
      }} />
    );
  }

  const sections: MarketSection[] = search.section ? [search.section] : [];
  const discoverHeading = <MarketDiscovery {...discovery.controls} />;
  sections.push({
    key: "watchlist",
    label: "watchlist quotes",
    heading: (
      <View style={{ gap: space[6] }}>
        <SkrMarketCard quote={skrQuote} />
        <Card glow="brand" style={{ gap: space[3] }}>
          <Txt variant="heading">Check a token before you share it</Txt>
          <Txt muted>Scan a token for its safety report or a wallet to see its PnL.</Txt>
          <ScanButton />
        </Card>
        <View style={{ gap: space[2] }}>
          <Txt variant="title" accessibilityRole="header">Your watchlist</Txt>
          {watchError ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{watchError}</Txt> : null}
        </View>
      </View>
    ),
    items: watched.map((token) => {
      const quote = quotes.prices.get(token.address);
      return { key: token.address, cachedAsOf: quote?.cachedAsOf,
        token: { ...token, priceUsd: quote?.priceUsd ?? null, asOf: quote?.asOf, change24hPct: quote?.change24hPct } };
    }),
    asOf: quotes.changeAsOf,
    timeLabel: "24h change as of",
    reservePriceTime: true,
    pending: watched.length > 0 && quotes.pending && quotes.prices.size === 0,
    skeletonCount: watched.length,
    paused: quotes.paused,
    error: quotes.error,
    cached: quotes.prices.size > 0,
    stale: quotes.stale,
    refetch: quotes.refetch,
    empty: "Star a token from search or Discover to watch it here.",
  }, discovery.stockQuery ? {
    key: "discover",
    heading: discoverHeading,
    content: <StocksOnSolana query={discovery.stockQuery} />,
  } : {
    key: "discover",
    label: "Discover",
    heading: discoverHeading,
    items: discovery.items,
    pending: discovery.query.isPending,
    paused: discovery.query.isPaused,
    error: discovery.query.error,
    cached: discovery.items.length > 0,
    stale: discovery.query.data?.stale,
    asOf: discovery.query.data?.asOf,
    refetch: discovery.query.refetch,
    empty: "No pools to show. Try another list.",
  });

  return (
    <Screen edges={["top"]}>
      <MarketTokenList
        sections={sections}
        renderToken={renderRow}
        refreshing={refreshing && !paused}
        onRefresh={() => void refresh()}
        header={(
          <View style={{ gap: space[4] }}>
            <View style={{ gap: space[1] }}>
              <Txt variant="label" color={c.brand}>Solana markets</Txt>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
                <Txt variant="display" accessibilityRole="header">Market</Txt>
                <Button title="Refresh" accessibilityLabel="Refresh market quotes" variant="ghost" disabled={paused} loading={refreshing} onPress={() => void refresh()} />
              </View>
              <Txt variant="body" muted>Track your tokens and bring fresh prices into a room.</Txt>
            </View>
            <MarketSearchInput value={search.input} onChangeText={search.setInput} />
          </View>
        )}
        footer={<Button title="Browse the Skills Market" variant="secondary" onPress={() => router.push("/market")} />}
      />
      {shared ? <ShareTokenSheet token={shared} onClose={() => setShared(undefined)} /> : null}
    </Screen>
  );
}
