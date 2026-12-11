import { useRouter } from "expo-router";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useLargeText } from "@/hooks/use-large-text";
import { SKR_MINT } from "@/solana/config";
import { useTokens } from "@/theme";
import { formatCompactUsd, formatPriceUsd, formatSignedPercent } from "./format";
import type { useMarketToken } from "./hooks";
import { PoweredByCoingecko } from "./PoweredByCoingecko";
import { MarketAsOf } from "./MarketAsOf";

export function SkrMarketCard({ quote }: { quote: ReturnType<typeof useMarketToken> }) {
  const router = useRouter();
  const largeText = useLargeText();
  const { c, space, radius } = useTokens();
  const { data, isPending, error, isFetching, isPaused, refetch } = quote;
  const token = data?.token;
  const change = token?.change24hPct;
  const changeColor = change == null || Number(change) === 0 ? c.text : Number(change) > 0 ? c.verified : c.tampered;
  const stats = [
    ["Price", formatPriceUsd(token?.priceUsd), c.text],
    ["24h change", formatSignedPercent(change), changeColor],
    ["Holders", token?.holderCount?.toLocaleString() ?? "N/A", c.text],
    ["Liquidity", formatCompactUsd(token?.liquidityUsd), c.text],
  ];

  return (
    <Card glow="brand" style={{ gap: space[3] }}>
      <View style={{ gap: space[1] }}>
        <Txt variant="label" color={c.brand}>Seeker token</Txt>
        <Txt variant="title" accessibilityRole="header">SKR</Txt>
      </View>
      {isPending && !isPaused ? (
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading SKR quote" accessibilityState={{ busy: true }}
          style={{ height: 80, borderRadius: radius.md, backgroundColor: c.surfaceSunken }} />
      ) : null}
      {token ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space[2] }}>
          {stats.map(([label, value, color]) => (
            <View key={label} accessible accessibilityLabel={`${label}: ${value}`} style={{ width: largeText ? "100%" : "50%", gap: space[1] }}>
              <Txt variant="caption" muted>{label}</Txt>
              <Txt variant="mono" color={color} style={{ fontVariant: ["tabular-nums"] }}>{value}</Txt>
            </View>
          ))}
        </View>
      ) : null}
      {data ? <MarketAsOf asOf={data.asOf} cached={data.stale || !!error || isPaused} /> : null}
      <PoweredByCoingecko />
      {error || data?.stale || isPaused ? (
        <View style={{ gap: space[1] }}>
          {error ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{error.message}</Txt> : null}
          <Button title="Retry SKR quote" variant="ghost" loading={isFetching} onPress={() => void refetch()} />
        </View>
      ) : null}
      <Button title="View SKR details" variant="secondary" onPress={() => router.push({ pathname: "/token/[address]", params: { address: SKR_MINT } })} />
    </Card>
  );
}
