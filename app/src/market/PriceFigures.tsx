import { memo } from "react";
import Svg, { Polyline } from "react-native-svg";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { formatSignedPercent } from "./format";

export const Sparkline = memo(function Sparkline({ values }: { values: readonly string[] }) {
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
    <Svg accessible accessibilityRole="image" width="100%" height={32} viewBox="0 0 200 32" preserveAspectRatio="none"
      accessibilityLabel={`Recent price history: from ${values[0]} to ${values[values.length - 1]} USD`}>
      <Polyline points={points} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" />
    </Svg>
  );
});

export function PercentChange({ label, value }: { label: string; value: string | null }) {
  const { c } = useTokens();
  const sign = Number(value);
  const color = sign > 0 ? c.verified : sign < 0 ? c.tampered : c.textMuted;
  return <Txt variant="caption" color={color} style={{ fontVariant: ["tabular-nums"] }}>{`${label} ${formatSignedPercent(value)}`}</Txt>;
}
