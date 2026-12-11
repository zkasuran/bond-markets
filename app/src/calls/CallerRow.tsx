import { Ionicons } from "@expo/vector-icons";
import { Pressable, View } from "react-native";
import { Avatar } from "@/components/ui/Avatar";
import { Pill } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useLargeText } from "@/hooks/use-large-text";
import { formatMarketTime, formatPriceUsd, formatSignedPercent } from "@/market/format";
import { figures } from "@/market/token-detail/TokenDataBlock";
import type { Identity } from "@/model/node";
import { useTokens } from "@/theme";
import { ellipsify } from "@/utils/ellipsify";
import { CallExplorerLink } from "./CallReceipt";
import type { CallerHistory, ScoredCall } from "./history";

function Metric({ label, value, change }: { label: string; value: string; change?: string | null }) {
  const { c } = useTokens();
  const n = Number(change);
  const largeText = useLargeText();
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={{ flexGrow: 1, flexBasis: largeText ? "100%" : 80, minWidth: 0 }}>
      <Txt variant="caption" muted>{label}</Txt>
      <Txt variant="mono" style={figures} color={n > 0 ? c.verified : n < 0 ? c.tampered : c.text}
        numberOfLines={largeText ? undefined : 1} adjustsFontSizeToFit={!largeText}>{value}</Txt>
    </View>
  );
}

function CallResult({ row, symbol }: { row: ScoredCall; symbol?: string }) {
  const { c, space } = useTokens();
  const { call, entry, exit, currentPriceUsd, returnPct } = row;
  const mint = ellipsify(call.token, 6, "…");
  const awaitingClose = row.status === "awaiting_price";
  const direction = call.direction === "up" ? "Up" : "Down";
  return (
    <View style={{ borderTopWidth: 1, borderColor: c.border, paddingTop: space[2], gap: space[2] }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] }}>
        <Txt variant="callout" style={{ flexShrink: 1 }}>{symbol || mint}</Txt>
        <Txt variant="caption" color={call.direction === "up" ? c.verified : c.tampered}>{`${direction} · ${call.horizon}`}</Txt>
        {awaitingClose ? <Pill label="Awaiting close" /> : null}
      </View>
      {symbol ? <Txt variant="mono" muted>{mint}</Txt> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        <Metric label="Entry" value={formatPriceUsd(entry.priceUsd, undefined, 6)} />
        <Metric label={exit || awaitingClose ? "Close" : "Now"} value={formatPriceUsd(exit?.priceUsd ?? currentPriceUsd, undefined, 6)} />
        <Metric label={exit ? "Final return" : "Return so far"} value={returnPct === null ? "Pending" : formatSignedPercent(returnPct)} change={returnPct} />
      </View>
      <Txt variant="caption" muted>{`Horizon: ${formatMarketTime(row.resolvesAt)}`}</Txt>
      {row.priceAsOf ? (
        <Txt variant="caption" color={row.stale ? c.warning : c.textMuted}>
          {`${row.stale ? "Last available price" : "Price as of"}: ${formatMarketTime(row.priceAsOf)}`}
        </Txt>
      ) : <Txt variant="caption" muted>{awaitingClose ? "Waiting for the horizon price." : "Pull to refresh the price."}</Txt>}
      <CallExplorerLink signature={row.signature} cluster={row.cluster} />
    </View>
  );
}

export function CallerRow({ caller, member, symbols, expanded, toggle }: {
  caller: CallerHistory;
  member?: Identity & { handle?: string };
  symbols: ReadonlyMap<string, string>;
  expanded: boolean;
  toggle: () => void;
}) {
  const { c, space } = useTokens();
  const wallet = ellipsify(caller.wallet, 5, "…");
  const name = member?.handle ? `@${member.handle}` : member?.displayName || wallet;
  const callCount = `${caller.calls} ${caller.calls === 1 ? "call" : "calls"}`;
  const hitRate = caller.hitRatePct === null ? "Unscored" : `${Number(caller.hitRatePct).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  const agent = member?.kind === "agent";
  return (
    <Card style={{ gap: space[3] }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityHint="Show or hide call history"
        testID={`caller-${caller.key}`} onPress={toggle} style={{ gap: space[3] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Txt variant="mono" muted style={figures}>{`#${caller.rank}`}</Txt>
          <Avatar did={caller.did} name={name} kind={member?.kind ?? "human"} size={34} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Txt variant="heading">{name}</Txt>
            <Txt variant="caption" muted style={figures}>{member ? `${wallet} · ${callCount}` : callCount}</Txt>
            {agent || caller.sgtMint ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[1] }}>
              {agent ? <Pill label="Agent" tone="agent" /> : null}
              {caller.sgtMint ? <Pill label="Seeker" tone="brand" /> : null}
            </View> : null}
          </View>
          <Ionicons name={expanded ? "chevron-up" : "chevron-down"} color={c.textMuted} size={18} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
          <Metric label="Hit rate" value={hitRate} />
          <Metric label="Average return" value={caller.averageReturnPct === null ? "Unscored" : formatSignedPercent(caller.averageReturnPct)} change={caller.averageReturnPct} />
          <Metric label="Best call" value={caller.bestReturnPct === null ? "Unscored" : formatSignedPercent(caller.bestReturnPct)} change={caller.bestReturnPct} />
        </View>
      </Pressable>
      {expanded && [false, true].map((resolved) => {
        const rows = caller.history.filter((row) => (row.status === "resolved") === resolved);
        const title = resolved ? "Resolved calls" : "Open calls";
        return (
          <View key={title} style={{ gap: space[2] }}>
            <Txt variant="label" accessibilityRole="header">{`${title} (${rows.length})`}</Txt>
            {rows.map((row) => <CallResult key={row.signature} row={row} symbol={symbols.get(row.signature)} />)}
          </View>
        );
      })}
    </Card>
  );
}
