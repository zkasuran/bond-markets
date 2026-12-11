import { useState } from "react";
import { Pressable, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { type MarketScreenPreset } from "./contracts";
import { useMarketNewPools, useMarketScreen, useMarketStocks, useMarketTrending } from "./hooks";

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

export function useMarketDiscovery() {
  const [section, setSection] = useState<DiscoverySection>("trending");
  const [preset, setPreset] = useState<MarketScreenPreset>("liquid_movers");
  const trending = useMarketTrending(section === "trending");
  const recent = useMarketNewPools(section === "new");
  const screen = useMarketScreen(preset, section === "screen");
  const stocks = useMarketStocks(section === "stocks");
  const pools = { trending, new: recent, screen, stocks: null }[section];
  const items = pools?.data?.pools.map((pool) => ({
    key: pool.address,
    token: { ...pool.baseToken, poolName: pool.name, priceUsd: pool.priceUsd, change24hPct: pool.change24hPct },
  })) ?? [];
  return { controls: { section, setSection, preset, setPreset }, query: pools ?? stocks, items, stockQuery: pools ? null : stocks };
}

export function MarketDiscovery({ section, setSection, preset, setPreset }: ReturnType<typeof useMarketDiscovery>["controls"]) {
  const { space } = useTokens();
  return (
    <View style={{ gap: space[3] }}>
      <Txt variant="title" accessibilityRole="header">Discover</Txt>
      <View accessibilityRole="tablist" accessibilityLabel="Discover lists" style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        {(Object.keys(SECTIONS) as DiscoverySection[]).map((item) => (
          <Choice key={item} label={SECTIONS[item]} selected={item === section} onPress={() => setSection(item)} />
        ))}
      </View>
      {section === "screen" ? (
        <View accessibilityRole="tablist" accessibilityLabel="Screener presets" style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
          {(Object.keys(PRESETS) as MarketScreenPreset[]).map((item) => (
            <Choice key={item} label={PRESETS[item]} selected={item === preset} onPress={() => setPreset(item)} />
          ))}
        </View>
      ) : null}
    </View>
  );
}
