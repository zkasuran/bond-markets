import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { formatCompactUsd, formatPriceUsd } from "@/market/format";
import type { AlertPayload } from "@/model/alert";
import { useTokens } from "@/theme";
import { alertConditionText } from "./description";
import { alertTokenRoute } from "./links";

export function AlertReceiptCard({ payload, roomId }: { payload: AlertPayload; roomId: string }) {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  const { token, kind, priceUsd, liquidityUsd, asOf } = payload;
  const liquidity = kind === "liquidity_drop_pct";
  return (
    <View style={{ backgroundColor: c.surface, borderColor: c.border, borderWidth: 1, borderRadius: radius.lg, padding: space[3], gap: space[2] }}>
      <Pressable accessibilityRole="link" accessibilityHint="Open token details" onPress={() => router.push(alertTokenRoute(token, roomId))}
        style={{ gap: space[1] }}>
        <Txt variant="label" color={c.agent}>{liquidity ? "Liquidity alert" : "Price alert"}</Txt>
        <Txt variant="callout">{alertConditionText(payload)}</Txt>
        <Txt variant="heading" style={{ fontVariant: ["tabular-nums"] }}>{liquidity ? formatCompactUsd(liquidityUsd) : formatPriceUsd(priceUsd)}</Txt>
        <Txt variant="mono" muted>{`${token.slice(0, 6)}…${token.slice(-4)}`}</Txt>
        <Txt variant="caption" muted>{`${asOf.slice(0, 19).replace("T", " ")} UTC`}</Txt>
      </Pressable>
      <PoweredByCoingecko />
    </View>
  );
}
