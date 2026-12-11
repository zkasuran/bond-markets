import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { type MarketScreenPreset } from "./contracts";
import { useMarketNewPools, useMarketScreen, useMarketTrending } from "./hooks";
import { MarketTokenList } from "./MarketTokenList";
import type { MarketRowToken } from "./MarketTokenRow";
import { StocksOnSolana } from "./StocksOnSolana";

const SECTIONS = { trending: "Trending", new: "New pools", screen: "Screener", stocks: "Stocks on Solana" } as const;
const PRESETS = { liquid_movers: "Liquid movers", fresh_but_liquid: "Fresh with liquidity", big_volume: "High volume" } satisfies Record<MarketScreenPreset, string>;
type DiscoverySection = keyof typeof SECTIONS;

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { c, space, radius } = useTokens();
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: space[3], borderRadius: radius.pill, backgroundColor: selected ? c.brandSoft : c.surfaceAlt }}
    >
      <Txt variant="caption" color={selected ? c.verified : c.textMuted}>{label}</Txt>
    </Pressable>
  );
}

export function MarketDiscovery({ renderRow }: { renderRow: (token: MarketRowToken, key: string) => ReactNode }) {
  const { space } = useTokens();
  const [section, setSection] = useState<DiscoverySection>("trending");
  const [preset, setPreset] = useState<MarketScreenPreset>("liquid_movers");
  const trending = useMarketTrending(section === "trending");
  const recent = useMarketNewPools(section === "new");
  const screen = useMarketScreen(preset, section === "screen");
  const query = { trending, new: recent, screen, stocks: null }[section];

  return (
    <View style={{ gap: space[3] }}>
      <Txt variant="title" accessibilityRole="header">Discover</Txt>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        {(Object.keys(SECTIONS) as DiscoverySection[]).map((item) => (
          <Choice key={item} label={SECTIONS[item]} selected={item === section} onPress={() => setSection(item)} />
        ))}
      </View>
      {section === "screen" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
          {(Object.keys(PRESETS) as MarketScreenPreset[]).map((item) => (
            <Choice key={item} label={PRESETS[item]} selected={item === preset} onPress={() => setPreset(item)} />
          ))}
        </View>
      ) : null}
      {query ? (
        <MarketTokenList pending={query.isPending} error={query.error} retry={() => void query.refetch()} empty="No pools to show. Try another list.">
          {query.data?.pools.map((pool) => renderRow({
            ...pool.baseToken, poolName: pool.name, priceUsd: pool.priceUsd, change24hPct: pool.change24hPct,
          }, pool.address))}
        </MarketTokenList>
      ) : <StocksOnSolana />}
    </View>
  );
}
