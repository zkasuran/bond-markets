import { useState } from "react";
import { Image, View, type DimensionValue } from "react-native";
import { TokenAlertButton } from "@/alerts/AlertSheet";
import { CallAction } from "@/calls/CallSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { PoweredByCoingecko } from "../PoweredByCoingecko";
import type { MarketSafetyResponse, MarketToken, MarketTokenResponse } from "../contracts";
import { formatCompactUsd, formatPriceUsd, formatSignedPercent } from "../format";
import { useMarketSafety, useMarketToken, useMarketTrades } from "../hooks";
import { TokenActions } from "./TokenActions";
import { TokenChart } from "./TokenChart";
import { figures, quoteTime, TokenDataBlock } from "./TokenDataBlock";

const verdictLabels = { ok: "No flags detected", caution: "Caution", danger: "Danger", unknown: "Unknown" };

function TokenLogo({ token }: { token: MarketToken }) {
  const { c, radius } = useTokens();
  const [failed, setFailed] = useState(false);
  return (
    <View style={{ width: 48, height: 48, backgroundColor: c.surfaceAlt, borderRadius: radius.md,
      alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
      {!failed && token.imageUrl?.startsWith("https://") ? (
        <Image source={{ uri: token.imageUrl }} style={{ width: 48, height: 48 }} onError={() => setFailed(true)} />
      ) : <Txt variant="heading" color={c.verified}>{token.symbol?.slice(0, 1).toUpperCase() || "?"}</Txt>}
    </View>
  );
}

export function TokenQuote({ quote }: { quote: MarketTokenResponse }) {
  const { c, space } = useTokens();
  const { token } = quote;
  const change = Number(token.change24hPct);
  return (
    <View style={{ gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }}>
        <TokenLogo key={token.imageUrl} token={token} />
        <View style={{ flex: 1, gap: space[1] }}>
          <Txt variant="title" accessibilityRole="header" numberOfLines={2}>{token.name || token.symbol || "Solana token"}</Txt>
          {token.symbol ? <Txt variant="label" muted numberOfLines={1}>{token.symbol}</Txt> : null}
        </View>
      </View>
      <Txt variant="mono" muted selectable>{token.address}</Txt>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: space[2] }}>
        <Txt variant="display" style={figures}>{formatPriceUsd(token.priceUsd, undefined, 4)}</Txt>
        <Txt variant="caption" color={change > 0 ? c.verified : change < 0 ? c.tampered : c.textMuted} style={figures}>
          {`24h ${formatSignedPercent(token.change24hPct)}`}
        </Txt>
      </View>
      <Txt variant="caption" muted>{`Quote at ${quoteTime(quote.asOf)}`}</Txt>
    </View>
  );
}

function poolAge(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return "N/A";
  const units = [[86_400, "day"], [3_600, "hour"], [60, "minute"]] as const;
  for (const [size, name] of units) {
    const count = Math.floor(seconds / size);
    if (count > 0) return `${count.toLocaleString()} ${name}${count === 1 ? "" : "s"}`;
  }
  return "Under one minute";
}

function TokenStats({ token, safety, holdersLoading }: { token: MarketToken; safety?: MarketSafetyResponse; holdersLoading: boolean }) {
  const { c, space, radius } = useTokens();
  const rows = [
    ["Liquidity", formatCompactUsd(token.liquidityUsd)],
    ["FDV", formatCompactUsd(token.fdvUsd)],
    ["Market cap", formatCompactUsd(token.marketCapUsd)],
    ["24h volume", formatCompactUsd(token.volume24hUsd)],
    ["Holders", holdersLoading ? "Loading…" : safety?.facts.holderCount?.toLocaleString() ?? "N/A"],
    ["Top pool age", poolAge(token.topPool?.ageSeconds)],
  ];
  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading" accessibilityRole="header">Market stats</Txt>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        {rows.map(([label, value]) => (
          <View key={label} style={{ flexBasis: "46%", flexGrow: 1, backgroundColor: c.surfaceAlt,
            padding: space[2], borderRadius: radius.sm, gap: space[1] }}>
            <Txt variant="caption" muted>{label}</Txt>
            <Txt variant="mono" style={figures}>{value}</Txt>
          </View>
        ))}
      </View>
      <PoweredByCoingecko />
    </Card>
  );
}

export function SafetyReport({ report }: { report: MarketSafetyResponse }) {
  const { c, radius, space } = useTokens();
  const tone = { ok: c.verified, caution: c.warning, danger: c.tampered, unknown: c.textMuted };
  return (
    <View style={{ gap: space[2] }}>
      <View style={{ alignSelf: "flex-start", borderRadius: radius.pill, paddingHorizontal: space[3],
        paddingVertical: space[1], backgroundColor: c.surfaceAlt }}>
        <Txt variant="callout" color={tone[report.verdict]}>{verdictLabels[report.verdict]}</Txt>
      </View>
      {report.reasons.map((reason) => (
        <View key={reason.code} style={{ gap: space[1], borderTopColor: c.border, borderTopWidth: 1, paddingTop: space[2] }}>
          <Txt variant="label" color={tone[reason.level]}>{reason.level}</Txt>
          <Txt variant="caption">{reason.text}</Txt>
        </View>
      ))}
    </View>
  );
}

function HolderShare({ label, value, color }: { label: string; value: string | null; color: string }) {
  const { c, radius, space } = useTokens();
  const percent = value === null ? null : Number(value);
  const width = percent !== null && percent >= 0 && percent <= 100 ? `${percent}%` as DimensionValue : null;
  return (
    <View style={{ gap: space[1] }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space[2] }}>
        <Txt variant="caption" muted>{label}</Txt>
        <Txt variant="mono" style={figures}>{width !== null ? `${value}%` : "Unknown"}</Txt>
      </View>
      {width !== null ? (
        <View style={{ height: 8, borderRadius: radius.pill, backgroundColor: c.surfaceSunken, overflow: "hidden" }}>
          <View testID={`holder-bar-${label}`} style={{ width, height: "100%", backgroundColor: color }} />
        </View>
      ) : null}
    </View>
  );
}

export function TokenDetail({ address, roomId, parentId, onCallPosted, onCheckSafety }: {
  address: string;
  roomId?: string;
  parentId?: string;
  onCallPosted: (roomId: string) => void;
  onCheckSafety: () => void;
}) {
  const { c, space } = useTokens();
  const quote = useMarketToken(address);
  const safety = useMarketSafety(address);
  const trades = useMarketTrades(address);
  return (
    <>
      <TokenDataBlock label="Token overview" query={quote} skeletonHeight={126}>
        {(data) => <TokenQuote quote={data} />}
      </TokenDataBlock>
      {quote.data ? (
        <TokenActions quote={quote.data} refreshQuote={async () => (await quote.refetch({ throwOnError: true })).data} />
      ) : null}
      <CallAction token={address} symbol={quote.data?.token.symbol} roomId={roomId} parentId={parentId} onPosted={onCallPosted} />
      <TokenAlertButton address={address} roomId={roomId} name={quote.data?.token.symbol ?? undefined} />
      <Button title="Check token safety" variant="secondary" onPress={onCheckSafety} testID="token-check-safety" />
      <TokenChart address={address} />
      {quote.data ? <TokenStats token={quote.data.token} safety={safety.data} holdersLoading={safety.isPending} /> : null}
      <TokenDataBlock label="Safety report" query={safety} skeletonHeight={108}>
        {(data) => <SafetyReport report={data} />}
      </TokenDataBlock>
      {safety.data ? (
        <Card style={{ gap: space[3] }}>
          <Txt variant="heading" accessibilityRole="header">Top holders</Txt>
          <HolderShare label="Largest holder" value={safety.data.facts.topHolderPct} color={c.agent} />
          <HolderShare label="Top 10 holders" value={safety.data.facts.topTenHoldersPct} color={c.verified} />
          <PoweredByCoingecko />
        </Card>
      ) : null}
      <TokenDataBlock label="Recent trades" query={trades} skeletonHeight={104}>
        {({ trades: rows }) => rows.length ? rows.map(({ id, side, volumeUsd, tradedAt }) => (
          <View key={id} style={{ gap: space[1], paddingTop: space[2], borderTopWidth: 1, borderTopColor: c.border }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: space[2] }}>
              <Txt variant="label" color={side === "buy" ? c.verified : c.tampered}>{side === "buy" ? "Buy" : "Sell"}</Txt>
              <Txt variant="mono" style={figures}>{formatCompactUsd(volumeUsd)}</Txt>
            </View>
            <Txt variant="caption" muted style={figures}>{quoteTime(tradedAt)}</Txt>
          </View>
        )) : <Txt variant="caption" muted>No recent trades for this token.</Txt>}
      </TokenDataBlock>
    </>
  );
}
