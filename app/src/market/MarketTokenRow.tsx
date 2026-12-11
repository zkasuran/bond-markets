import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Keyboard, Pressable, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { ellipsify } from "@/utils/ellipsify";
import { formatPriceUsd, formatSignedPercent } from "./format";
import { MarketAsOf } from "./MarketAsOf";

export interface MarketRowToken {
  address: string;
  symbol?: string | null;
  name?: string | null;
  poolName?: string | null;
  priceUsd?: string | null;
  change24hPct?: string | null;
}

interface RowAction {
  icon: "star" | "star-outline" | "close";
  label: string;
  onPress: () => void;
}

export function marketTokenLabel(token: MarketRowToken): string {
  return token.symbol?.trim() || token.name?.trim() || ellipsify(token.address, 5);
}

export function MarketTokenRow({ token, cachedAsOf, onShare, action }: {
  token: MarketRowToken;
  cachedAsOf?: string;
  onShare: (token: MarketRowToken) => void;
  action: RowAction;
}) {
  const { c, space } = useTokens();
  const router = useRouter();
  const label = marketTokenLabel(token);
  const detail = token.poolName || (token.name && token.name !== label ? token.name : ellipsify(token.address, 5));
  const change = token.change24hPct === null || token.change24hPct === undefined ? null : Number(token.change24hPct);
  const changeColor = change === null || change === 0 ? c.textMuted : change > 0 ? c.verified : c.tampered;
  const iconTarget = { width: 44, minHeight: 48, alignItems: "center", justifyContent: "center" } as const;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${label}`}
        onPress={() => router.push({ pathname: "/token/[address]", params: { address: token.address } })}
        style={{ flex: 1, minWidth: 0, minHeight: 52, flexDirection: "row", alignItems: "center", gap: space[2], paddingVertical: space[1] }}
      >
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt variant="callout" numberOfLines={1}>{label}</Txt>
          <Txt variant="caption" muted numberOfLines={1}>{detail}</Txt>
          {cachedAsOf ? <MarketAsOf asOf={cachedAsOf} cached /> : null}
        </View>
        {token.priceUsd !== undefined ? (
          <View style={{ alignItems: "flex-end", maxWidth: "55%" }}>
            <Txt variant="mono" numberOfLines={1} adjustsFontSizeToFit style={{ fontVariant: ["tabular-nums"] }}>
              {formatPriceUsd(token.priceUsd)}
            </Txt>
            {change === null ? null : (
              <Txt variant="caption" color={changeColor} numberOfLines={1} adjustsFontSizeToFit style={{ fontVariant: ["tabular-nums"] }}>
                {`${formatSignedPercent(token.change24hPct)} 24h`}
              </Txt>
            )}
          </View>
        ) : null}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} style={iconTarget}>
        <Ionicons name={action.icon} size={18} color={action.icon === "star" ? c.brand : c.textMuted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Share ${label}`} onPress={() => {
        Keyboard.dismiss();
        onShare(token);
      }} style={iconTarget}>
        <Ionicons name="share-outline" size={18} color={c.textMuted} />
      </Pressable>
    </View>
  );
}
