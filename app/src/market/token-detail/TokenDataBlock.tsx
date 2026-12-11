import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { View, type TextStyle } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { PoweredByCoingecko } from "../PoweredByCoingecko";
import { MarketClientError } from "../client";
import type { MarketMeta } from "../contracts";
import { formatMarketTime } from "../format";

export const figures: TextStyle = { fontVariant: ["tabular-nums"] };

export function TokenSkeleton({ label, height }: { label: string; height: number }) {
  const { c, radius } = useTokens();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={{ height, borderRadius: radius.sm, backgroundColor: c.surfaceSunken }}
    />
  );
}

export function TokenDataBlock<T extends MarketMeta>({ label, skeletonHeight, query, controls, children }: {
  label: string;
  skeletonHeight: number;
  query: UseQueryResult<T>;
  controls?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { c, space } = useTokens();
  const { data, error, isFetching, refetch } = query;
  const saved = data?.stale || !!error;
  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading" accessibilityRole="header">{label}</Txt>
      {controls}
      {data ? children(data) : !error ? <TokenSkeleton label={`Loading ${label.toLowerCase()}`} height={skeletonHeight} /> : null}
      {data ? <>
        <Txt variant="caption" color={saved ? c.warning : c.textMuted}>
          {`${saved ? "Last update:" : "As of"} ${formatMarketTime(data.asOf)}`}
        </Txt>
        <PoweredByCoingecko />
      </> : null}
      {error ? (
        <Txt variant="caption" color={c.tampered} accessibilityLiveRegion="polite">
          {error instanceof MarketClientError ? error.message : "Could not load this data. Try again."}
        </Txt>
      ) : null}
      {error || data?.stale ? (
        <Button title={`Retry ${label.toLowerCase()}`} variant="secondary" loading={isFetching} onPress={() => void refetch()} />
      ) : null}
    </Card>
  );
}
