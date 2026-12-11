import { useState } from "react";
import { Pressable, StyleSheet, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Line, Polyline } from "react-native-svg";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { MARKET_CHART_TIMEFRAMES, type MarketCandle, type MarketChartTimeframe } from "../contracts";
import { formatMarketTime, formatPriceUsd } from "../format";
import { useMarketOhlcv } from "../hooks";
import { figures, TokenDataBlock } from "./TokenDataBlock";

const WIDTH = 300;
const HEIGHT = 148;
const INSET = 8;
const PLOT_WIDTH = WIDTH - 2 * INSET;
const PLOT_HEIGHT = HEIGHT - 2 * INSET;

function CloseChart({ candles }: { candles: MarketCandle[] }) {
  const { c, space } = useTokens();
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [selectedTime, setSelectedTime] = useState<number>();
  const closes = candles.map((candle) => Number(candle[4]));
  const low = Math.min(...closes);
  const spread = Math.max(...closes) - low;
  const start = candles[0][0];
  const duration = candles[candles.length - 1][0] - start;
  const points = candles.map(([time], index) => ({
    x: duration > 0 ? INSET + (time - start) / duration * PLOT_WIDTH : WIDTH / 2,
    y: spread > 0 ? HEIGHT - INSET - (closes[index] - low) / spread * PLOT_HEIGHT : HEIGHT / 2,
  }));
  const selectedIndex = candles.findIndex(([time]) => time === selectedTime);
  const index = selectedIndex < 0 ? candles.length - 1 : selectedIndex;
  const point = points[index];
  const candle = candles[index];
  const close = formatPriceUsd(candle[4], undefined, 6);
  const time = formatMarketTime(new Date(candle[0] * 1_000).toISOString());
  const color = closes[closes.length - 1] < closes[0] ? c.tampered : c.verified;

  function selectPoint({ nativeEvent: { locationX } }: GestureResponderEvent) {
    if (layoutWidth <= 0 || !Number.isFinite(locationX)) return;
    const x = locationX * WIDTH / layoutWidth;
    const nearest = points.reduce((best, next, i) => Math.abs(next.x - x) < Math.abs(points[best].x - x) ? i : best, 0);
    setSelectedTime(candles[nearest][0]);
  }

  return (
    <View style={{ gap: space[2] }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: space[2] }}>
        <Txt variant="mono" style={figures}>{`Close ${close}`}</Txt>
        <Txt variant="caption" muted style={figures}>{time}</Txt>
      </View>
      <View testID="token-chart-plot" onLayout={({ nativeEvent }) => setLayoutWidth(nativeEvent.layout.width)}>
        <Svg width="100%" height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" pointerEvents="none">
          {[INSET, HEIGHT / 2, HEIGHT - INSET].map((y) => (
            <Line key={y} x1={INSET} y1={y} x2={WIDTH - INSET} y2={y} stroke={c.borderStrong} strokeWidth={1} />
          ))}
          <Polyline points={points.map(({ x, y }) => `${x},${y}`).join(" ")} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" />
          <Line x1={point.x} y1={INSET} x2={point.x} y2={HEIGHT - INSET} stroke={c.textMuted} strokeDasharray="3 4" />
          <Circle cx={point.x} cy={point.y} r={4} fill={color} stroke={c.surface} strokeWidth={2} />
        </Svg>
        <Pressable
          testID="token-chart-touch"
          style={StyleSheet.absoluteFill}
          onPress={selectPoint}
          accessibilityRole="adjustable"
          accessibilityLabel="Candle close"
          accessibilityValue={{ text: `${close} at ${time}` }}
          accessibilityActions={[{ name: "decrement", label: "Previous candle" }, { name: "increment", label: "Next candle" }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (actionName !== "increment" && actionName !== "decrement") return;
            const next = Math.max(0, Math.min(candles.length - 1, index + (actionName === "increment" ? 1 : -1)));
            setSelectedTime(candles[next][0]);
          }}
        />
      </View>
      <Txt variant="caption" muted>Tap the chart to read a candle close.</Txt>
    </View>
  );
}

export function TokenChart({ address }: { address: string }) {
  const { c, radius, space } = useTokens();
  const [timeframe, setTimeframe] = useState<MarketChartTimeframe>("1h");
  const query = useMarketOhlcv(address, timeframe);

  const controls = (
    <View style={{ flexDirection: "row", gap: space[1] }}>
      {MARKET_CHART_TIMEFRAMES.map((interval) => {
        const selected = interval === timeframe;
        return (
          <Pressable
            key={interval}
            testID={`token-chart-${interval}`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${interval} candles`}
            onPress={() => setTimeframe(interval)}
            style={{ flex: 1, minHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: radius.sm,
              backgroundColor: selected ? c.brandSoft : c.surfaceAlt }}
          >
            <Txt variant="caption" color={selected ? c.verified : c.textMuted}>{interval}</Txt>
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <TokenDataBlock label="Price history" query={query} skeletonHeight={HEIGHT} controls={controls}>
      {({ candles }) => candles.length > 0 ? (
        <CloseChart key={timeframe} candles={candles} />
      ) : <Txt variant="caption" muted>No candles for this interval. Try another interval.</Txt>}
    </TokenDataBlock>
  );
}
