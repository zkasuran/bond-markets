import { Pressable, View } from "react-native";
import Svg, { Polyline } from "react-native-svg";
import { useRouter } from "expo-router";
import { TokenAlertButton } from "@/alerts/AlertSheet";
import { CallAction } from "@/calls/CallSheet";
import { Txt } from "@/components/ui/Text";
import { formatCompactUsd, formatPriceUsd, formatSignedPercent } from "@/market/format";
import { useMarketSafety, useMarketToken, type VisibleMarketQuote } from "@/market/hooks";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import type { TokenCardPayload } from "@/model/token-card";
import { useTokens } from "@/theme";
import { MAX_BODY_CHARS } from "./markdown";
import { shortMiddle } from "./receipt";

const figures = { fontVariant: ["tabular-nums" as const] };

/** Subtract in common decimal units before rounding the return to basis points. */
function sincePosted(live: string | undefined, posted: string): string | null {
  if (!live) return null;
  const [before, beforeFrac = ""] = posted.split(".");
  const [after, afterFrac = ""] = live.split(".");
  const scale = Math.max(beforeFrac.length, afterFrac.length);
  const entry = BigInt(before + beforeFrac.padEnd(scale, "0"));
  if (entry === 0n) return null;
  const delta = BigInt(after + afterFrac.padEnd(scale, "0")) - entry;
  const basisPoints = ((delta < 0n ? -delta : delta) * 10_000n + entry / 2n) / entry;
  return `${delta < 0n ? "-" : ""}${basisPoints / 100n}.${(basisPoints % 100n).toString().padStart(2, "0")}`;
}

function Sparkline({ values }: { values: string[] }) {
  const { c } = useTokens();
  const series = values.map(Number);
  if (series.length < 2 || !series.every(Number.isFinite)) return <Txt variant="caption" muted>Price history unavailable</Txt>;
  const low = Math.min(...series);
  const range = Math.max(...series) - low;
  const points = series.map((value, i) => {
    const x = 1 + (198 * i) / (series.length - 1);
    const y = range === 0 ? 16 : 30 - 28 * ((value - low) / range);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
  const color = series[series.length - 1] < series[0] ? c.tampered : c.brand;
  return (
    <Svg width="100%" height={32} viewBox="0 0 200 32" preserveAspectRatio="none" accessibilityLabel="Recent price history">
      <Polyline points={points} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" />
    </Svg>
  );
}

function Change({ label, value }: { label: string; value: string | null }) {
  const { c } = useTokens();
  const sign = Number(value);
  const color = sign > 0 ? c.verified : sign < 0 ? c.tampered : c.textMuted;
  return <Txt variant="caption" color={color} style={figures}>{`${label} ${formatSignedPercent(value)}`}</Txt>;
}

function quoteTime(iso: string) {
  return iso.slice(0, 19).replace("T", " ") + " UTC";
}

export function TokenCard({ payload, quote, roomId, nodeId }: {
  payload: TokenCardPayload;
  quote?: VisibleMarketQuote;
  roomId?: string;
  nodeId?: string;
}) {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  // Buffered list rows still display their receipt but only visible mints fetch detail.
  const address = quote ? payload.address : null;
  const details = useMarketToken(address, !!quote);
  const safety = useMarketSafety(address, !!quote);
  const token = details.data?.token;
  const price = quote?.price;
  const pool = token?.topPool;
  const verdict = safety.data?.verdict;
  const pending = !quote || quote.pending;
  const needsRetry = quote && ((!pending && !price) || quote.stale || details.isError || details.data?.stale || safety.isError);
  const change = quote?.asOf && quote.asOf >= payload.snapshotAt ? sincePosted(price?.priceUsd, payload.snapshotPriceUsd) : null;
  const stats = [
    ["Liquidity", formatCompactUsd(price?.liquidityUsd ?? token?.liquidityUsd)],
    ["FDV", formatCompactUsd(token?.fdvUsd)],
    ["24h volume", formatCompactUsd(price?.volume24hUsd ?? token?.volume24hUsd)],
  ];
  return (
    <View style={{ gap: space[1] }}>
      {payload.body ? <Txt variant="body">{payload.body.length > MAX_BODY_CHARS ? `${payload.body.slice(0, MAX_BODY_CHARS)}…` : payload.body}</Txt> : null}
      <View style={{ backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: radius.lg, padding: space[3], gap: space[2] }}>
        <Pressable
          accessibilityRole="link"
          accessibilityHint="Open token details"
          testID="open-token-card"
          onPress={() => router.push({ pathname: "/token/[address]", params: { address: payload.address, roomId, parentId: nodeId } })}
          style={({ pressed }) => ({ gap: space[2], opacity: pressed ? 0.8 : 1 })}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2], alignItems: "center" }}>
            <Txt variant="heading" numberOfLines={1} style={{ flexShrink: 1 }}>{payload.symbol}</Txt>
            <Txt variant="mono" muted>{shortMiddle(payload.address)}</Txt>
            {verdict && verdict !== "unknown" ? (
              <View style={{ paddingHorizontal: 6, borderRadius: radius.pill, backgroundColor: c.surfaceAlt }}>
                <Txt variant="caption" color={verdict === "danger" ? c.tampered : verdict === "caution" ? c.warning : c.verified}>
                  {`${safety.data?.stale || safety.isError ? "Last safety" : "Safety"}: ${verdict}`}
                </Txt>
              </View>
            ) : null}
          </View>
          <View>
            <Txt variant="label" muted>{quote?.stale ? "Last quote" : "Live price"}</Txt>
            {pending ? <View accessibilityLabel="Loading price" style={{ width: "58%", height: 26, borderRadius: 4, backgroundColor: c.surfaceSunken }} />
              : <Txt variant="title" style={figures}>{formatPriceUsd(price?.priceUsd)}</Txt>}
            {quote?.asOf && price ? <Txt variant="caption" muted>{quoteTime(quote.asOf)}</Txt> : null}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
            <Change label="Since posted" value={change} />
            <Change label="24h" value={price?.change24hPct ?? token?.change24hPct ?? null} />
          </View>
          {details.isPending ? <View accessibilityLabel="Loading price history" style={{ height: 32, borderRadius: 4, backgroundColor: c.surfaceAlt }} />
            : <Sparkline values={token?.spark ?? []} />}
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space[3], rowGap: space[1] }}>
            {stats.map(([label, value]) => (
              <View key={label}>
                <Txt variant="caption" muted>{label}</Txt>
                <Txt variant="mono" style={figures}>{value}</Txt>
              </View>
            ))}
          </View>
          <Txt variant="caption" muted numberOfLines={2}>
            {`Top pool: ${pool ? [pool.name || shortMiddle(pool.address), pool.dex].filter(Boolean).join(" · ") : "N/A"}`}
          </Txt>
          <View style={{ paddingTop: space[2], borderTopWidth: 1, borderTopColor: c.border }}>
            <Txt variant="caption" style={figures}>{`Posted price ${formatPriceUsd(payload.snapshotPriceUsd)}`}</Txt>
            <Txt variant="caption" muted>{quoteTime(payload.snapshotAt)}</Txt>
          </View>
        </Pressable>
        {needsRetry ? (
          <Txt accessibilityRole="button" variant="caption" color={c.brand} onPress={() => {
            quote.retry(); void details.refetch(); void safety.refetch();
          }}>Refresh market data</Txt>
        ) : null}
        <CallAction token={payload.address} symbol={payload.symbol} roomId={roomId} parentId={nodeId} />
        <PoweredByCoingecko />
        <TokenAlertButton address={payload.address} roomId={roomId} name={payload.symbol} />
      </View>
    </View>
  );
}
