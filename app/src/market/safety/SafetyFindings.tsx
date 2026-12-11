import { View } from "react-native";
import { Txt } from "@/components/ui/Text";
import type { SafetyCardPayload, SafetyLevel } from "@/model/safety-card";
import { useTokens } from "@/theme";

const verdictCopy = {
  ok: "These checks found no warning signs.",
  caution: "Some checks found warning signs.",
  danger: "At least one check found a serious warning.",
  unknown: "There is not enough data to give a verdict.",
};

const reasonTitles = new Map([
  ["honeypot", "Ability to sell"],
  ["freeze_authority", "Can accounts be locked?"],
  ["mint_authority", "Can anyone create more tokens?"],
  ["top_holder", "Largest wallet's share"],
  ["top_ten_holders", "Top 10 wallets' share"],
  ["developer_holding", "Developer's share"],
  ["liquidity", "Money available to trade"],
  ["pool_age", "Age of the main trading pool"],
  ["launchpad", "Token launch progress"],
  ["sell_pressure_1h", "Trading in the last hour"],
  ["trade_counts_24h", "Trading in the last 24 hours"],
  ["gt_score", "GeckoTerminal score"],
  ["holder_count", "Wallets holding this token"],
]);

const reasonLabels = { ok: "No flag", caution: "Warning", danger: "Serious warning", unknown: "Data missing" };

function useVerdictColors() {
  const { c } = useTokens();
  return { ok: c.verified, caution: c.warning, danger: c.tampered, unknown: c.textMuted };
}

export function SafetyVerdict({ level }: { level: SafetyLevel }) {
  const colors = useVerdictColors();
  return (
    <View>
      <Txt variant="title" accessibilityRole="header" color={colors[level]}>{level.toUpperCase()}</Txt>
      <Txt variant="caption" muted>{verdictCopy[level]}</Txt>
    </View>
  );
}

export function SafetyReasons({ reasons }: { reasons: SafetyCardPayload["reasons"] }) {
  const { c, space } = useTokens();
  const colors = useVerdictColors();
  if (!reasons.length) return <Txt variant="caption" muted>No check results were reported.</Txt>;

  return (
    <View style={{ gap: space[2] }}>
      {reasons.map(({ code, level, text }) => (
        <View key={code} accessible style={{ gap: space[1], borderTopWidth: 1, borderColor: c.border, paddingTop: space[2] }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: space[2] }}>
            <Txt variant="callout">{reasonTitles.get(code) ?? "Check result"}</Txt>
            <Txt variant="caption" color={colors[level]}>{reasonLabels[level]}</Txt>
          </View>
          <Txt variant="caption">{text}</Txt>
        </View>
      ))}
    </View>
  );
}
