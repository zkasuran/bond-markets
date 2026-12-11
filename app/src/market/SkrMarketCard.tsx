import { useRouter } from "expo-router";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { SKR_MINT } from "@/solana/config";
import { useTokens } from "@/theme";
import { formatCompactUsd, formatMarketTime, formatPriceUsd, formatSignedPercent } from "./format";
import type { useMarketToken } from "./hooks";
import { PoweredByCoingecko } from "./PoweredByCoingecko";

export function SkrMarketCard({ quote }: { quote: ReturnType<typeof useMarketToken> }) {
  const router = useRouter();
  const { c, space, radius } = useTokens();
  const { data, isPending, isError, refetch } = quote;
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
      {isPending ? (
        <View accessibilityLabel="Loading SKR quote" accessibilityState={{ busy: true }}
          style={{ height: 80, borderRadius: radius.md, backgroundColor: c.surfaceSunken }} />
      ) : null}
      {token ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space[2] }}>
          {stats.map(([label, value, color]) => (
            <View key={label} style={{ width: "50%", gap: space[1] }}>
              <Txt variant="caption" muted>{label}</Txt>
              <Txt variant="mono" color={color} style={{ fontVariant: ["tabular-nums"] }}>{value}</Txt>
            </View>
          ))}
        </View>
      ) : null}
      {data?.stale || (token && isError) ? <Txt variant="caption" color={c.warning}>Showing the last available SKR quote.</Txt> : null}
      {data ? <Txt variant="caption" muted>{`As of ${formatMarketTime(data.asOf)}`}</Txt> : null}
      <PoweredByCoingecko />
      {isError ? (
        <View style={{ gap: space[1] }}>
          <Txt variant="caption" color={c.tampered} accessibilityRole="alert">Could not refresh the SKR quote. Try again.</Txt>
          <Button title="Retry SKR quote" variant="ghost" onPress={() => void refetch()} />
        </View>
      ) : null}
      <Button title="View SKR details" variant="secondary" onPress={() => router.push({ pathname: "/token/[address]", params: { address: SKR_MINT } })} />
    </Card>
  );
}
