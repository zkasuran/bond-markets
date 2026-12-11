import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { Button } from "../components/ui/Button";
import { Screen } from "../components/ui/Screen";
import { Txt } from "../components/ui/Text";
import { PoweredByCoingecko } from "../market/PoweredByCoingecko";
import { useTokens } from "../theme";

interface ReportQuery {
  data?: { asOf: string; stale: boolean };
  error: Error | null;
  isFetching?: boolean;
  refetch: () => Promise<unknown>;
}

export function AddressReport({ title, address, query, refreshTitle = "Refresh report", children }: {
  title: string; address: string | null; query: ReportQuery; refreshTitle?: string; children: ReactNode;
}) {
  const router = useRouter();
  const { c, radius, space } = useTokens();
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Txt variant="label" color={c.brand}>Solana mainnet</Txt>
          <Button title="Back" variant="ghost" onPress={() => router.canGoBack() ? router.back() : router.replace("/scan")} />
        </View>
        <Txt variant="display">{title}</Txt>
        {address ? <Txt variant="mono" muted selectable>{address}</Txt> : <Txt>Scan a valid Solana address to open this report.</Txt>}
        {address && !query.data && !query.error ? (
          <View accessibilityRole="progressbar" accessibilityLabel={`Loading ${title}`} style={{ gap: space[2] }}>
            <View style={{ width: "62%", height: 20, borderRadius: radius.sm, backgroundColor: c.surfaceAlt }} />
            <View style={{ width: "44%", height: 16, borderRadius: radius.sm, backgroundColor: c.surfaceAlt }} />
          </View>
        ) : null}
        {address && query.error ? (
          <Txt accessibilityLiveRegion="polite">{query.error.message}</Txt>
        ) : null}
        {address && query.data ? (
          <View style={{ gap: space[1] }}>
            <Txt variant="caption" muted>{query.data.stale || query.error ? "Cached as of" : "As of"} {new Date(query.data.asOf).toLocaleString()}</Txt>
            <PoweredByCoingecko />
          </View>
        ) : null}
        {address ? children : null}
        {address && (query.error || query.data?.stale) ? (
          <Button title={query.error ? "Retry report" : refreshTitle} variant="secondary"
            loading={query.isFetching} onPress={() => void query.refetch()} />
        ) : null}
      </ScrollView>
    </Screen>
  );
}
