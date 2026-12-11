import type { ReactNode } from "react";
import { View } from "react-native";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import type { MarketMeta } from "@/market/contracts";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { PercentChange, Sparkline } from "@/market/PriceFigures";
import { formatCompactUsd, formatMarketTime, formatPriceUsd, priceChangePercent } from "@/market/format";
import type { ScoutCard } from "@/market/scout-card";
import { useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

const figures = { fontVariant: ["tabular-nums" as const] };
const titles = { token: "Token quote", safety: "Safety check", chart: "Price history", pools: "Trending Solana pools", pnl: "Wallet PnL" };
const presets = { liquid_movers: "Liquid movers", fresh_but_liquid: "Fresh liquid pools", big_volume: "High volume pools" };
const verdicts = { ok: "OK", caution: "Caution", danger: "Danger", unknown: "Unknown" };

function PnlAmount({ label, usd }: { label: string; usd: string }) {
  const { c } = useTokens();
  const sign = Number(usd);
  const color = sign < 0 ? c.tampered : sign > 0 ? c.verified : c.textMuted;
  return <Txt variant="caption" color={color} style={figures}>{`${label}: ${usd.startsWith("-") ? "" : "+"}${formatCompactUsd(usd)}`}</Txt>;
}

function ResultBody({ card }: { card: ScoutCard }) {
  const { c, space } = useTokens();
  switch (card.kind) {
    case "token": {
      const { token } = card;
      const pool = token.topPool;
      return <>
        <Txt variant="heading">{[token.name, token.symbol].filter(Boolean).join(" · ") || shortMiddle(token.address)}</Txt>
        <Txt variant="title" style={figures}>{formatPriceUsd(token.priceUsd)}</Txt>
        <PercentChange label="24h" value={token.change24hPct} />
        <Sparkline values={token.spark} />
        <Txt variant="caption" style={figures}>{`Liquidity ${formatCompactUsd(token.liquidityUsd)} · FDV ${formatCompactUsd(token.fdvUsd)}`}</Txt>
        <Txt variant="caption" style={figures}>{`24h volume ${formatCompactUsd(token.volume24hUsd)}`}</Txt>
        {pool ? <Txt variant="caption" muted>{`Top pool: ${[pool.name || shortMiddle(pool.address), pool.dex].filter(Boolean).join(" · ")}`}</Txt> : null}
      </>;
    }
    case "safety": {
      const colors = { ok: c.verified, caution: c.warning, danger: c.tampered, unknown: c.textMuted };
      return <>
        <Txt variant="heading" color={colors[card.verdict]}>{`${card.symbol || shortMiddle(card.address)}: ${verdicts[card.verdict]}`}</Txt>
        {card.reasons.slice(0, 3).map((reason, i) => <Txt key={i} variant="callout">{reason.text}</Txt>)}
      </>;
    }
    case "chart": {
      const first = card.candles[0];
      const last = card.candles.at(-1);
      return <>
        <Txt variant="heading">{`${shortMiddle(card.address)} · ${card.tf} candles`}</Txt>
        {first && last ? <>
          <Txt variant="callout" style={figures}>{`Last close ${formatPriceUsd(last[4])}`}</Txt>
          <Txt variant="caption" muted>{`Candle at ${formatMarketTime(new Date(last[0] * 1_000).toISOString())}`}</Txt>
          {card.candles.length > 1 ? <Sparkline values={card.candles.map((candle) => candle[4])} /> : null}
          <PercentChange label="Over this period" value={priceChangePercent(last[4], first[1])} />
        </> : <Txt variant="caption" muted>No candles in this period.</Txt>}
      </>;
    }
    case "pools": return <>
      {card.pools.length === 0 ? <Txt variant="caption" muted>No pools matched.</Txt> : null}
      {card.pools.map((pool) => (
        <View key={pool.address} style={{ gap: space[1] }}>
          <Txt variant="callout">{[pool.name || pool.baseToken.symbol || shortMiddle(pool.address), pool.dex].filter(Boolean).join(" · ")}</Txt>
          <Txt variant="caption" style={figures}>{`${formatPriceUsd(pool.priceUsd)} · Liquidity ${formatCompactUsd(pool.liquidityUsd)}`}</Txt>
          <PercentChange label="24h" value={pool.change24hPct} />
        </View>
      ))}
    </>;
    case "pnl": return <>
      <Txt variant="heading">{shortMiddle(card.address)}</Txt>
      <PnlAmount label="Realized" usd={card.totalRealizedPnlUsd} />
      <PnlAmount label="Unrealized" usd={card.totalUnrealizedPnlUsd} />
      {card.topTokens.length > 0 ? <Txt variant="label" muted>Realized by token</Txt> : null}
      {card.topTokens.map((token) => <PnlAmount key={token.address} label={token.symbol || shortMiddle(token.address)} usd={token.realizedPnlUsd} />)}
    </>;
  }
}

/** The snapshot Scout returned, including its data time. Opening an old answer needs no market read. */
export function ScoutResultCard({ card, children }: { card: ScoutCard; children: ReactNode }) {
  const { c, space } = useTokens();
  const title = card.kind === "pools" && card.preset ? presets[card.preset] : titles[card.kind];
  return (
    <Card glow="agent" style={{ padding: space[3], gap: space[2] }}>
      <Txt variant="label" color={c.agent} accessibilityRole="header">{title}</Txt>
      <ResultBody card={card} />
      <ScoutMarketSource asOf={card.asOf} stale={card.stale} />
      {children}
    </Card>
  );
}

export function ScoutMarketSource({ asOf, stale }: Pick<MarketMeta, "asOf" | "stale">) {
  const { c } = useTokens();
  return (
    <>
      <Txt variant="caption" color={stale ? c.warning : c.textMuted} style={figures}>
        {`${stale ? "Stale data as of" : "As of"} ${formatMarketTime(asOf)}`}
      </Txt>
      <PoweredByCoingecko />
    </>
  );
}
