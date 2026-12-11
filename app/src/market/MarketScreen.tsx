import { useIsFocused, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { ScanButton } from "@/scan/ScanButton";
import { useBond } from "@/state/store";
import { watchSymbol } from "@/model/watch";
import { useTokens } from "@/theme";
import { MarketSearch } from "./MarketSearch";
import { MarketTokenList } from "./MarketTokenList";
import { marketTokenLabel, MarketTokenRow, type MarketRowToken } from "./MarketTokenRow";
import { MarketDiscovery } from "./MarketDiscovery";
import { ShareTokenSheet } from "./ShareTokenSheet";
import { SkrMarketCard } from "./SkrMarketCard";
import { useWatchPrices } from "./use-watch-prices";

export default function MarketScreen() {
  const router = useRouter();
  const { c, space } = useTokens();
  const focused = useIsFocused();
  const watched = useBond((s) => s.personalWatchlist);
  const setWatch = useBond((s) => s.setPersonalWatch);
  const [shared, setShared] = useState<MarketRowToken>();
  const [watchError, setWatchError] = useState<string>();
  const mints = watched.map(({ address }) => address);
  const quotes = useWatchPrices(mints, focused);

  function renderRow(token: MarketRowToken, key: string) {
    const saved = mints.includes(token.address);
    const label = marketTokenLabel(token);
    return (
      <MarketTokenRow key={key} token={token} onShare={setShared} action={{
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

  return (
    <Screen edges={["top"]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space[4], paddingBottom: space[8], gap: space[6] }}>
        <View style={{ gap: space[1] }}>
          <Txt variant="label" color={c.brand}>Solana markets</Txt>
          <Txt variant="display" accessibilityRole="header">Market</Txt>
          <Txt variant="body" muted>Track your tokens and bring fresh prices into a room.</Txt>
        </View>
        <MarketSearch renderRow={renderRow} />
        <SkrMarketCard focused={focused} />
        <Card glow="brand" style={{ gap: space[3] }}>
          <Txt variant="heading">Check a token before you share it</Txt>
          <Txt muted>Scan a token for its safety report or a wallet to see its PnL.</Txt>
          <ScanButton />
        </Card>
        <View style={{ gap: space[3] }}>
          <Txt variant="title" accessibilityRole="header">Your watchlist</Txt>
          {watchError ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{watchError}</Txt> : null}
          {quotes.stale ? <Txt variant="caption" color={c.warning}>Showing the last available quotes.</Txt> : null}
          <MarketTokenList
            empty="Star a token from search or Discover to watch it here."
            pending={focused && watched.length > 0 && quotes.pending && quotes.prices.size === 0}
            error={quotes.error}
            retry={() => void quotes.refetch()}
          >
            {watched.map((token) => {
              const quote = quotes.prices.get(token.address);
              return renderRow({ ...token, priceUsd: quote?.priceUsd ?? null, change24hPct: quote?.change24hPct }, token.address);
            })}
          </MarketTokenList>
        </View>
        <MarketDiscovery renderRow={renderRow} />
        <Button title="Browse the Skills Market" variant="secondary" onPress={() => router.push("/market")} />
      </ScrollView>
      {shared ? <ShareTokenSheet token={shared} onClose={() => setShared(undefined)} /> : null}
    </Screen>
  );
}
