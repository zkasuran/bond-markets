import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { PoweredByCoingecko } from "./PoweredByCoingecko";
import { MarketAsOf } from "./MarketAsOf";
import type { MarketMeta } from "./contracts";

export function MarketTokenList({ pending, error, snapshot, retry, empty, children }: {
  pending?: boolean;
  error?: Error | null;
  snapshot?: Pick<MarketMeta, "asOf" | "stale">;
  retry: () => void;
  empty: string;
  children?: ReactNode[];
}) {
  const { c, space, radius } = useTokens();
  const cachedAsOf = snapshot && (snapshot.stale || error) ? snapshot.asOf : undefined;

  return (
    <View style={{ gap: space[2] }}>
      {cachedAsOf ? <MarketAsOf asOf={cachedAsOf} cached /> : null}
      {error || cachedAsOf ? (
        <View style={{ gap: space[1] }}>
          {error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>{error.message}</Txt> : null}
          <Pressable accessibilityRole="button" onPress={retry} style={{ alignSelf: "flex-start", paddingVertical: space[2] }}>
            <Txt variant="callout" color={c.brand}>Try again</Txt>
          </Pressable>
        </View>
      ) : null}
      {pending ? (
        <View accessibilityLabel="Loading market quotes" accessibilityState={{ busy: true }} style={{ gap: space[2] }}>
          {[0, 1].map((key) => <View key={key} style={{ height: 52, borderRadius: radius.md, backgroundColor: c.surfaceSunken }} />)}
        </View>
      ) : null}
      {children?.length ? children : !pending && !error ? <Txt variant="caption" muted>{empty}</Txt> : null}
      <PoweredByCoingecko />
    </View>
  );
}
