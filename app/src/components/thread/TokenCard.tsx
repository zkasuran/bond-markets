import { memo } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { TokenAlertButton } from "@/alerts/AlertSheet";
import { CallAction } from "@/calls/CallSheet";
import { Txt } from "@/components/ui/Text";
import { formatCompactUsd, formatMarketTime, formatPriceUsd, priceChangePercent } from "@/market/format";
import { useMarketSafety, useMarketToken } from "@/market/hooks";
import { MarketAsOf } from "@/market/MarketAsOf";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { PercentChange, Sparkline } from "@/market/PriceFigures";
import { tokenSafetyRoute } from "@/market/safety/route";
import { TokenLogo } from "@/market/TokenLogo";
import type { TokenCardPayload } from "@/model/token-card";
import { useTokens } from "@/theme";
import { MAX_BODY_CHARS } from "./markdown";
import { shortMiddle } from "./receipt";
import { useThreadQuote } from "./ThreadPrices";

const figures = { fontVariant: ["tabular-nums" as const] };
const NO_HISTORY: readonly string[] = [];

export const TokenCard = memo(function TokenCard({ payload, roomId, nodeId }: {
  payload: TokenCardPayload;
  roomId?: string;
  nodeId?: string;
}) {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  const quote = useThreadQuote(nodeId, payload.address);
  // Buffered list rows still display their receipt but only visible mints fetch detail.
  const address = quote ? payload.address : null;
  const details = useMarketToken(address, !!quote);
  const safety = useMarketSafety(address, !!quote);
  const detail = details.data;
  const report = safety.data;
  const token = detail?.token;
  const price = quote?.price;
  const pool = token?.topPool;
  const verdict = report?.verdict;
  const pending = !quote || quote.pending;
  const error = quote?.error ?? details.error ?? safety.error;
  const needsRetry = quote && ((!pending && !price) || error || quote.stale || detail?.stale || report?.stale);
  const savedSafety = report?.stale || safety.isError;
  const savedDetail = detail?.stale || details.isError;
  const change = quote?.asOf && quote.asOf >= payload.snapshotAt ? priceChangePercent(price?.priceUsd, payload.snapshotPriceUsd) : null;
  const detailChange = price?.change24hPct == null ? token?.change24hPct : null;
  const stats = [
    ["Liquidity", price?.liquidityUsd, token?.liquidityUsd],
    ["FDV", null, token?.fdvUsd],
    ["24h volume", price?.volume24hUsd, token?.volume24hUsd],
  ] as const;

  function renderStats(fromQuote: boolean) {
    const rows = stats.filter(([, value]) => (value != null) === fromQuote);
    return rows.length ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space[3], rowGap: space[1] }}>
        {rows.map(([label, value, fallback]) => (
          <View key={label}>
            <Txt variant="caption" muted>{label}</Txt>
            <Txt variant="mono" style={figures}>{formatCompactUsd(value ?? fallback)}</Txt>
          </View>
        ))}
      </View>
    ) : null;
  }

  return (
    <View style={{ gap: space[1] }}>
      {payload.body ? <Txt variant="body">{payload.body.length > MAX_BODY_CHARS ? `${payload.body.slice(0, MAX_BODY_CHARS)}…` : payload.body}</Txt> : null}
      <View testID="token-card" style={{ backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: radius.lg, padding: space[3], gap: space[2] }}>
        <Pressable
          accessibilityRole="link"
          accessibilityHint="Open token details"
          testID="open-token-card"
          onPress={() => router.push({ pathname: "/token/[address]", params: { address: payload.address, roomId, parentId: nodeId } })}
          style={({ pressed }) => ({ gap: space[2], opacity: pressed ? 0.8 : 1 })}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2], alignItems: "center" }}>
            <TokenLogo key={token?.imageUrl} imageUrl={token?.imageUrl} symbol={payload.symbol} size={24} />
            <Txt variant="heading" numberOfLines={1} style={{ flexShrink: 1 }}>{payload.symbol}</Txt>
            <Txt variant="mono" muted>{shortMiddle(payload.address)}</Txt>
            {report && verdict && verdict !== "unknown" ? (
              <View style={{ paddingHorizontal: 6, borderRadius: radius.pill, backgroundColor: c.surfaceAlt }}>
                <Txt variant="caption" color={verdict === "danger" ? c.tampered : verdict === "caution" ? c.warning : c.verified}>
                  {`${savedSafety ? "Last safety" : "Safety"}: ${verdict}`}
                </Txt>
                <MarketAsOf asOf={report.asOf} cached={savedSafety} label={savedSafety ? "Cached safety as of" : "Safety as of"} />
              </View>
            ) : report && savedSafety ? <MarketAsOf asOf={report.asOf} cached label="Cached safety as of" /> : null}
          </View>
          <View>
            <Txt variant="label" muted>{quote?.stale ? (price ? "Last quote" : "Price unavailable") : "Live price"}</Txt>
            {pending ? <View accessibilityLabel="Loading price" style={{ width: "58%", height: 26, borderRadius: 4, backgroundColor: c.surfaceSunken }} />
              : <Txt variant="title" style={figures}>{formatPriceUsd(price?.priceUsd)}</Txt>}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
            <PercentChange label="Since posted" value={change} />
            {detailChange == null ? <PercentChange label="24h" value={price?.change24hPct ?? null} /> : null}
          </View>
          {renderStats(true)}
          {quote?.asOf && price ? <MarketAsOf asOf={quote.asOf} cached={quote.stale} label={quote.stale ? "Cached quote as of" : "Quote as of"} /> : null}
          {detailChange != null ? <PercentChange label="24h" value={detailChange} /> : null}
          {!payload.snapshotSpark && (details.isPending ? <View accessibilityLabel="Loading price history" style={{ height: 32, borderRadius: 4, backgroundColor: c.surfaceAlt }} />
            : <Sparkline values={token?.spark ?? NO_HISTORY} />)}
          {renderStats(false)}
          <Txt variant="caption" muted numberOfLines={2}>
            {`Top pool: ${pool ? [pool.name || shortMiddle(pool.address), pool.dex].filter(Boolean).join(" · ") : "N/A"}`}
          </Txt>
          {detail ? <MarketAsOf asOf={detail.asOf} cached={savedDetail} label={savedDetail ? "Cached token details as of" : "Token details as of"} /> : null}
          <View style={{ paddingTop: space[2], borderTopWidth: 1, borderTopColor: c.border }}>
            <Txt variant="caption" style={figures}>{`Posted price ${formatPriceUsd(payload.snapshotPriceUsd)}`}</Txt>
            <Txt variant="caption" muted>{formatMarketTime(payload.snapshotAt)}</Txt>
            {payload.snapshotSpark ? <>
              <Txt variant="caption" muted>Price during this move</Txt>
              <Sparkline values={payload.snapshotSpark} />
            </> : null}
          </View>
        </Pressable>
        <PoweredByCoingecko />
        <Txt variant="caption" color={c.brand} accessibilityRole="link" testID="open-token-card-safety"
          onPress={() => router.push(tokenSafetyRoute(payload.address, { roomId, parentId: nodeId }))}>Check token safety</Txt>
        {error ? <Txt variant="caption" color={c.warning} accessibilityLiveRegion="polite">{error.message}</Txt> : null}
        {needsRetry ? (
          <Txt accessibilityRole="button" variant="caption" color={c.brand} onPress={() => {
            quote.retry(); void details.refetch(); void safety.refetch();
          }}>Refresh market data</Txt>
        ) : null}
        <CallAction token={payload.address} symbol={payload.symbol} roomId={roomId} parentId={nodeId} />
        <TokenAlertButton address={payload.address} roomId={roomId} name={payload.symbol} />
      </View>
    </View>
  );
});
