"use no memo";

import { FlexWidget, TextWidget, type WidgetInfo } from "react-native-android-widget";
import { MARKET_ATTRIBUTION } from "../market/contracts";
import { families, paletteForScheme, radius, type Palette } from "../theme";
import type { WidgetData } from "./data";

export const WATCHLIST_WIDGETS = ["BondWatchlist", "BondWatchlistWide"] as const;
export const REFRESH_PRICES = "REFRESH_PRICES";

const watchlistLink = { clickAction: "OPEN_URI", clickActionData: { uri: "bondmarkets://markets" } };
const subscript = "₀₁₂₃₄₅₆₇₈₉";

function compactPrice(price: string): string {
  return price.replace(/(0[.,])(0{3,})(?=[1-9])/, (_, start: string, zeros: string) =>
    `${start}0${String(zeros.length).replace(/\d/g, (digit) => subscript[Number(digit)])}`);
}

function WatchlistWidget({ data, width, c }: { data: WidgetData; width: number; c: Palette }) {
  const compact = width < 240;
  const padding = compact ? 6 : 12;
  const contentWidth = Math.max(1, width - 2 * padding);
  const symbolWidth = Math.floor(contentWidth * 0.26);
  const priceWidth = Math.floor(contentWidth * 0.44);
  const numberStyle = { fontFamily: families.mono, fontSize: compact ? 11 : 14, adjustsFontSizeToFit: true, textAlign: "right" } as const;
  const dataTime = data.asOf ? `${data.asOf.slice(0, 10)} ${data.asOf.slice(11, 16)}Z` : null;
  const footer = dataTime ? `${data.status === "stale" ? "Saved" : "As of"} ${dataTime}` : "Tap to retry prices";
  const empty = data.status === "setup" ? "Open Bond to set up your watchlist" : "Add tokens to your watchlist";

  return (
    <FlexWidget style={{
      width: "match_parent", height: "match_parent", paddingHorizontal: padding, paddingVertical: 4,
      borderRadius: radius.lg, backgroundColor: c.surface,
    }}>
      <FlexWidget {...watchlistLink} accessibilityLabel="Edit your Bond Markets watchlist"
        style={{ width: "match_parent", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <TextWidget text={compact ? "Watchlist" : "Bond Markets watchlist"} maxLines={1}
          style={{ color: c.text, fontFamily: families.medium, fontSize: compact ? 13 : 16 }} />
        <TextWidget text="24h" style={{ color: c.textMuted, fontSize: 11 }} />
      </FlexWidget>
      <FlexWidget style={{ flex: 1, width: "match_parent", justifyContent: "center" }}>
        {data.rows.map((row) => (
          <FlexWidget key={row.address} clickAction="OPEN_URI"
            clickActionData={{ uri: `bondmarkets://token/${row.address}` }}
            accessibilityLabel={`${row.symbol}, ${row.price}, 24 hour change ${row.change}. Open token.`}
            style={{ width: "match_parent", flex: 1, flexDirection: "row", alignItems: "center" }}>
            <TextWidget text={row.symbol} maxLines={1} truncate="END"
              style={{ width: symbolWidth, color: c.text, fontFamily: families.medium, fontSize: compact ? 11 : 14 }} />
            <TextWidget text={compact ? compactPrice(row.price) : row.price} maxLines={1}
              style={{ ...numberStyle, width: priceWidth, color: c.text }} />
            <TextWidget text={row.change} maxLines={1} style={{
              ...numberStyle, width: contentWidth - symbolWidth - priceWidth,
              color: row.direction === "up" ? c.verified : row.direction === "down" ? c.tampered : c.textMuted,
            }} />
          </FlexWidget>
        ))}
        {data.status === "loading" && (
          <FlexWidget style={{ flexGap: 4 }}>
            <TextWidget text="Updating prices" style={{ color: c.textMuted, fontSize: 12 }} />
            <FlexWidget style={{ width: contentWidth, height: 8, borderRadius: 4, backgroundColor: c.surfaceSunken }} />
            <FlexWidget style={{ width: Math.floor(contentWidth * 0.7), height: 8, borderRadius: 4, backgroundColor: c.surfaceSunken }} />
          </FlexWidget>
        )}
        {data.rows.length === 0 && data.status !== "loading" && (
          <TextWidget {...watchlistLink} text={data.status === "error" ? "Open your watchlist in Bond" : empty}
            style={{ color: c.brand, fontFamily: families.medium, fontSize: compact ? 12 : 14 }} />
        )}
      </FlexWidget>
      {(data.rows.length > 0 || data.status === "error") && (
        <TextWidget clickAction={REFRESH_PRICES} accessibilityLabel={`${footer}. Refresh watchlist prices.`} text={footer}
          maxLines={1} style={{ color: c.textMuted, fontSize: compact ? 10 : 11, width: "match_parent", adjustsFontSizeToFit: true }} />
      )}
      <TextWidget text={MARKET_ATTRIBUTION.text} clickAction="OPEN_URI" clickActionData={{ uri: MARKET_ATTRIBUTION.url }}
        maxLines={1} style={{ color: c.textMuted, fontSize: compact ? 10 : 11 }} />
    </FlexWidget>
  );
}

export function renderWatchlistWidget(data: WidgetData, info: WidgetInfo) {
  return {
    light: <WatchlistWidget data={data} width={info.width} c={paletteForScheme("light")} />,
    dark: <WatchlistWidget data={data} width={info.width} c={paletteForScheme("dark")} />,
  };
}
