import { Linking, Pressable, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { formatMarketTime, formatPriceUsd } from "@/market/format";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { callClusterLabel, type CallAnchor, type CallNodePayload } from "@/model/call";
import type { Identity } from "@/model/node";
import { SeekerStanding } from "@/seeker/SeekerStanding";
import { useBond } from "@/state/store";
import { explorerTxUrl } from "@/solana/explorer";
import { useTokens } from "@/theme";
import { useCallVerification } from "./verification";

export function CallExplorerLink({ signature, cluster }: Pick<CallAnchor, "signature" | "cluster">) {
  const { c, space } = useTokens();
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={`View call on Solana Explorer (${callClusterLabel(cluster)})`}
      style={{ flexDirection: "row", alignItems: "center", gap: space[1], minHeight: 32 }}
      onPress={() => void Linking.openURL(explorerTxUrl(signature, cluster)).catch(() => undefined)}>
      <Ionicons name="open-outline" size={14} color={c.brand} />
      <Txt variant="caption" style={{ flexShrink: 1 }} color={c.brand}>{`Solana Explorer · ${callClusterLabel(cluster)}`}</Txt>
    </Pressable>
  );
}

export function CallReceipt({ payload, author }: { payload: CallNodePayload; author?: Identity }) {
  const { c, space } = useTokens();
  const { call, symbol, note } = payload;
  const self = useBond((s) => s.identity?.did === call.did ? s.identity : null);
  const member = self?.seekerAttestation ? self : author;
  const result = useCallVerification(payload, author?.seekerAttestation);
  const verified = result.data?.status === "verified" ? result.data : undefined;
  const rejected = result.data?.status === "rejected" ? result.data : undefined;
  const direction = call.direction === "up" ? "Up" : "Down";
  const directionColor = call.direction === "up" ? c.verified : c.tampered;
  const mint = `${call.token.slice(0, 6)}…${call.token.slice(-4)}`;
  return (
    <Card style={{ gap: space[2] }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] }}>
        <Ionicons name={call.direction === "up" ? "arrow-up" : "arrow-down"} color={directionColor} size={16} />
        <Txt variant="heading" numberOfLines={1} style={{ flexShrink: 1 }}>{symbol ?? mint}</Txt>
        <Txt variant="caption" color={directionColor}>{`${direction} · ${call.horizon}`}</Txt>
      </View>
      {symbol ? <Txt variant="mono" muted numberOfLines={1}>{mint}</Txt> : null}
      <Txt variant="label" accessibilityLiveRegion="polite" color={verified ? c.verified : rejected ? c.tampered : c.warning}>
        {verified ? "Call verified" : rejected ? "Call rejected" : "Call pending"}
      </Txt>
      <Txt variant="callout" style={{ fontVariant: ["tabular-nums"] }}>
        {`${verified ? "Entry price" : "Quoted price"} ${formatPriceUsd(verified?.entry.priceUsd ?? call.entryPriceUsd)}`}
      </Txt>
      <Txt variant="caption" muted>{verified
        ? `${verified.entry.tf} candle at ${formatMarketTime(verified.entry.at)}`
        : `Quote as of ${formatMarketTime(call.entryAt)}`}</Txt>
      <PoweredByCoingecko />
      {verified ? (
        <Txt variant="caption" muted>{`Solana block time ${formatMarketTime(new Date(verified.blockTime * 1_000).toISOString())}`}</Txt>
      ) : null}
      {note ? <Txt variant="body">{note}</Txt> : null}
      {rejected ? <Txt variant="caption" color={c.tampered}>{rejected.message}</Txt> : null}
      {!verified && !rejected ? <>
        <Txt variant="caption" muted>{result.failureReason?.message ?? "Checking Solana finality and entry price."}</Txt>
        {result.isError && !result.isFetching ? (
          <Txt variant="callout" accessibilityRole="button" color={c.brand} onPress={() => void result.refetch()}>
            Retry verification
          </Txt>
        ) : null}
      </> : null}
      <CallExplorerLink signature={payload.signature} cluster={payload.cluster} />
      {verified && member?.seekerAttestation && <SeekerStanding call={call} author={member} />}
    </Card>
  );
}
