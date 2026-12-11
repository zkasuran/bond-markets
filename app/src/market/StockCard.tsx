import { Pressable, View } from "react-native";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import type { StockCardPayload } from "@/model/stock-card";
import { useTokens } from "@/theme";
import { comparePrices, formatMarketTime, formatPriceUsd, formatSignedPercent } from "./format";
import { PoweredByCoingecko } from "./PoweredByCoingecko";

const figures = { fontVariant: ["tabular-nums" as const] };

function spreadLabel(comparison: ReturnType<typeof comparePrices>) {
  if (!comparison) return "Premium or discount unavailable";
  const { sign, percent } = comparison;
  if (sign === 0) return `At reference: ${formatSignedPercent(percent)}`;
  if (percent === "0.00") return `Premium: <${formatSignedPercent("0.01")}`;
  if (percent === "-0.00") return `Discount: >${formatSignedPercent("-0.01")}`;
  return `${sign > 0 ? "Premium" : "Discount"}: ${formatSignedPercent(percent)}`;
}

export function StockCard({ quote, onShare }: { quote: StockCardPayload; onShare?: (quote: StockCardPayload) => void }) {
  const { c, space } = useTokens();
  const { market } = quote;
  const venue = market.dexName ?? market.dex;
  const price = formatPriceUsd(market.priceUsd);
  const unit = quote.referenceUnit === "share" ? "share" : "troy ounce";
  const comparison = comparePrices(market.priceUsd, quote.referencePriceUsd);
  const sign = comparison?.sign ?? 0;

  return (
    <Card style={{ gap: space[2] }}>
      <View>
        <Txt variant="label" color={c.brand}>{`Tokenized ${quote.assetType}`}</Txt>
        <Txt variant="heading" accessibilityRole="header">{`${quote.name} (${quote.symbol.toUpperCase()})`}</Txt>
        <Txt variant="callout" muted>{market.name ?? market.coingeckoId}{market.symbol ? ` (${market.symbol.toUpperCase()})` : ""}</Txt>
        <Txt variant="caption" muted>{`Solana · ${venue}${market.quoteCoingeckoId ? ` · ${market.quoteCoingeckoId}` : ""}`}</Txt>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space[4], rowGap: space[1] }}>
        <View style={{ flexShrink: 1 }}>
          <Txt variant="caption" muted>Onchain / token</Txt>
          <Txt variant="heading" style={figures}>{price}</Txt>
        </View>
        <View style={{ flexShrink: 1 }}>
          <Txt variant="caption" muted>{`Reference / ${unit}`}</Txt>
          <Txt variant="heading" style={figures}>{comparison ? formatPriceUsd(quote.referencePriceUsd) : "Unavailable"}</Txt>
        </View>
      </View>
      <Txt variant="callout" style={figures} color={sign > 0 ? c.verified : sign < 0 ? c.tampered : c.textMuted}>{spreadLabel(comparison)}</Txt>
      <View style={{ paddingTop: space[2], borderTopWidth: 1, borderColor: c.border }}>
        {market.tradedAt ? <Txt variant="caption" muted style={figures}>{`Last trade: ${formatMarketTime(market.tradedAt)}`}</Txt> : null}
        <Txt variant="caption" color={quote.stale ? c.warning : c.textMuted} style={figures}>
          {`${quote.stale ? "Cached quote" : "Quote"} as of ${formatMarketTime(quote.asOf)}`}
        </Txt>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space[2] }}>
        <PoweredByCoingecko />
        {onShare ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Share ${quote.name} at ${price} on ${venue}`}
            onPress={() => onShare(quote)} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: space[2] }}>
            <Txt variant="callout" color={c.brand}>Share quote</Txt>
          </Pressable>
        ) : null}
      </View>
    </Card>
  );
}
