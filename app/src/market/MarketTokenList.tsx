import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { PoweredByCoingecko } from "./PoweredByCoingecko";

export function MarketTokenList({ pending, error, retry, empty, children }: {
  pending?: boolean;
  error?: Error | null;
  retry: () => void;
  empty: string;
  children?: ReactNode[];
}) {
  const { c, space, radius } = useTokens();

  return (
    <View style={{ gap: space[2] }}>
      {error ? (
        <View style={{ gap: space[1] }}>
          <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>{error.message}</Txt>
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
