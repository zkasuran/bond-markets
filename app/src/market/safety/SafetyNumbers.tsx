import { View } from "react-native";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useLargeText } from "@/hooks/use-large-text";
import { useTokens } from "@/theme";
import type { MarketSafetyResponse } from "../contracts";
import { formatPoolAge, formatPriceUsd } from "../format";

type Facts = MarketSafetyResponse["facts"];
type TradeCounts = NonNullable<Facts["topPool"]>["trades1h"];
const UNKNOWN = "Unknown";

function percent(value: string | number | null | undefined) {
  return value == null ? UNKNOWN : `${value}%`;
}

function trades(counts: TradeCounts | undefined) {
  return counts ? `${counts.buys.toLocaleString()} buys / ${counts.sells.toLocaleString()} sells` : UNKNOWN;
}

export function SafetyNumbers({ facts }: { facts: Facts }) {
  const { c, radius, space } = useTokens();
  const largeText = useLargeText();
  const { topPool, gtScore, launchpad } = facts;
  const stats = [
    ["Money available to trade", topPool?.liquidityUsd == null ? UNKNOWN : formatPriceUsd(topPool.liquidityUsd)],
    ["Main trading pool age", topPool?.ageSeconds == null ? UNKNOWN : formatPoolAge(topPool.ageSeconds)],
    ["GeckoTerminal score", gtScore === null ? UNKNOWN : `${gtScore.toLocaleString(undefined, { maximumFractionDigits: 1 })} / 100`],
    ["Wallets holding the token", facts.holderCount?.toLocaleString() ?? UNKNOWN],
    ["Largest wallet's share", percent(facts.topHolderPct)],
    ["Top 10 wallets' share", percent(facts.topTenHoldersPct)],
    ["Developer's share", percent(facts.developerHoldingPct)],
    ["Trades in the last hour", trades(topPool?.trades1h)],
    ["Trades in the last 24 hours", trades(topPool?.trades24h)],
  ];
  if (launchpad) stats.push(["Token launch progress", launchpad.completed ? "Complete" : percent(launchpad.graduationPct)]);

  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading" accessibilityRole="header">Key numbers</Txt>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        {stats.map(([label, value]) => (
          <View key={label} accessible accessibilityLabel={`${label}: ${value}`} style={{ flexBasis: largeText ? "100%" : "46%", flexGrow: 1, backgroundColor: c.surfaceAlt,
            borderRadius: radius.sm, padding: space[2], gap: space[1] }}>
            <Txt variant="caption" muted>{label}</Txt>
            <Txt variant="mono" style={{ fontVariant: ["tabular-nums"] }}>{value}</Txt>
          </View>
        ))}
      </View>
    </Card>
  );
}
