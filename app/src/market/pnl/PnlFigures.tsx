import { View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import type { MarketWalletPnlResponse } from "../contracts";
import { formatSignedUsd } from "../format";

export function pnlTime(asOf: string): string {
  return `${asOf.slice(0, 10)} ${asOf.slice(11, 19)} UTC`;
}

export function shortWalletAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-6)}`;
}

function Amount({ label, value, exact = false }: { label: string; value: string | null; exact?: boolean }) {
  const { c } = useTokens();
  const sign = Number(value);
  const color = sign > 0 ? c.verified : sign < 0 ? c.tampered : c.textMuted;
  const prefix = sign > 0 ? "+" : "";
  const display = exact && value !== null ? `${prefix}${value} USD` : formatSignedUsd(value);
  return (
    <View accessible accessibilityLabel={`${label}: ${display}`} style={{ flexGrow: 1, flexBasis: 100, gap: 2 }}>
      <Txt variant="caption" muted>{label}</Txt>
      <Txt variant="mono" color={color} style={{ fontVariant: ["tabular-nums"] }} selectable>
        {display}
      </Txt>
    </View>
  );
}

export function PnlAmounts({ realized, unrealized, exact = false }: { realized: string; unrealized: string; exact?: boolean }) {
  const { space } = useTokens();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
      <Amount label="Realized PnL" value={realized} exact={exact} />
      <Amount label="Unrealized PnL" value={unrealized} exact={exact} />
    </View>
  );
}

export function PnlMovers({ data, title = "Top movers", limit = data.topTokens.length }: {
  data: MarketWalletPnlResponse;
  title?: string;
  limit?: number;
}) {
  const { c, space } = useTokens();
  return (
    <View style={{ gap: space[2] }}>
      <View>
        <Txt variant="label" muted>{title}</Txt>
        <Txt variant="caption" faint>{`${data.tokensRanked.toLocaleString()} of ${data.totalTokens.toLocaleString()} tokens ranked`}</Txt>
      </View>
      {data.topTokens.slice(0, limit).map((token) => {
        const label = token.symbol?.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "").trim() || shortWalletAddress(token.address);
        return (
          <View key={token.address} style={{ gap: space[1], borderTopWidth: 1, borderTopColor: c.border, paddingTop: space[2] }}>
            <Txt variant="callout">{label}</Txt>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
              <Amount label="Realized" value={token.realizedPnlUsd} />
              <Amount label="Unrealized" value={token.unrealizedPnlUsd} />
            </View>
          </View>
        );
      })}
    </View>
  );
}
