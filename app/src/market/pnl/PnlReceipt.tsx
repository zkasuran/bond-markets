import { View } from "react-native";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import type { PnlCardPayload } from "@/model/pnl-card";
import { useTokens } from "@/theme";
import { PoweredByCoingecko } from "../PoweredByCoingecko";
import { useMarketWalletPnl } from "../hooks";
import { MarketAsOf } from "../MarketAsOf";
import { OFFLINE_MESSAGE } from "../../utils/offline";
import { comparePnl } from "./compare";
import { PnlAmounts, PnlMovers, pnlTime, shortWalletAddress } from "./PnlFigures";

const RECEIPT_MOVERS = 3;

export function PnlReceipt({ payload: { snapshot } }: { payload: PnlCardPayload }) {
  const { c, space } = useTokens();
  const router = useRouter();
  const query = useMarketWalletPnl(snapshot.address, { recheck: true });
  const { data } = query;
  const comparable = query.fetchStatus === "idle" && !query.isError && data && !data.stale && data.asOf >= snapshot.asOf;
  const delta = comparable ? comparePnl(data, snapshot) : null;
  let status = "Waiting for Bond to finish opening.";
  if (query.isFetching) status = "Checking live PnL…";
  else if (query.isError || query.isPaused || data?.stale) {
    status = `Live check unavailable. ${query.error?.message ?? (query.isPaused ? OFFLINE_MESSAGE : "Check again shortly.")}`;
  }
  else if (data) status = comparable ? `Checked live · ${pnlTime(data.asOf)}` : "Live data predates this snapshot. Check again shortly.";

  return (
    <Card style={{ padding: space[3], gap: space[3] }}>
      <View style={{ gap: space[1] }}>
        <Txt variant="heading" accessibilityRole="header">Proof of PnL</Txt>
        <Txt variant="caption" color={c.verified}>Wallet binding verified</Txt>
        <Txt variant="mono" muted accessibilityLabel={snapshot.address}>{shortWalletAddress(snapshot.address)}</Txt>
        <Txt variant="caption" muted>{`Shared snapshot · ${pnlTime(snapshot.asOf)}`}</Txt>
      </View>
      <PnlAmounts realized={snapshot.totalRealizedPnlUsd} unrealized={snapshot.totalUnrealizedPnlUsd} />
      <PnlMovers data={snapshot} limit={RECEIPT_MOVERS} />
      <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: space[2], gap: space[2] }}>
        <Txt variant="caption" color={comparable ? c.verified : c.textMuted} accessibilityLiveRegion="polite">{status}</Txt>
        {data && (data.stale || query.isError || query.isPaused) ? <MarketAsOf asOf={data.asOf} cached /> : null}
        {delta && (delta.realized !== "0" || delta.unrealized !== "0") ? (
          <View style={{ gap: space[1] }}>
            <Txt variant="label" muted>Change since shared</Txt>
            <PnlAmounts realized={delta.realized} unrealized={delta.unrealized} exact />
          </View>
        ) : null}
        {delta?.moversChanged && data ? <PnlMovers data={data} title="Top movers changed" limit={RECEIPT_MOVERS} /> : null}
        <PoweredByCoingecko />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[1] }}>
        <Button title="Check again" variant="ghost" style={{ minHeight: 44, paddingHorizontal: space[1] }}
          onPress={() => void query.refetch()} disabled={query.isFetching || !query.isEnabled} />
        <Button title="View wallet PnL" variant="ghost" style={{ minHeight: 44, paddingHorizontal: space[1] }}
          onPress={() => router.push({ pathname: "/pnl/[address]", params: { address: snapshot.address } })} />
      </View>
    </Card>
  );
}
