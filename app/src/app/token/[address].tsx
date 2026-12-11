import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { Screen } from "@/components/ui/Screen";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { formatPriceUsd } from "@/market/format";
import { useMarketToken } from "@/market/hooks";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { isSolanaAddress } from "@/market/reference";
import { TokenSafety } from "@/scan/TokenSafety";
import { useTokens } from "@/theme";
import { TokenAlertButton } from "@/alerts/AlertSheet";

export default function TokenScreen() {
  const { address, room, section } = useLocalSearchParams<{ address: string; room?: string; section?: string }>();
  const mint = isSolanaAddress(address) ? address : null;
  return section === "safety" ? <TokenSafety address={mint} /> : <TokenDetails mint={mint} roomId={room} />;
}

function TokenDetails({ mint, roomId }: { mint: string | null; roomId?: string }) {
  const quote = useMarketToken(mint);
  const router = useRouter();
  const { c, space } = useTokens();
  return (
    <Screen padded>
      <View style={{ gap: space[3] }}>
        <Button title="Back" variant="secondary" onPress={() => router.canGoBack() ? router.back() : router.replace("/")} />
        <Txt variant="label" muted>Solana token</Txt>
        <Txt variant="title">{quote.data?.token.name || quote.data?.token.symbol || "Token details"}</Txt>
        <Txt variant="mono" selectable>{mint || "Check the mint and try again."}</Txt>
        {mint && quote.isPending ? <View accessibilityLabel="Loading token" style={{ width: "60%", height: 24, borderRadius: 4, backgroundColor: c.surfaceSunken }} /> : null}
        {quote.data ? <>
          <Txt variant="heading" style={{ fontVariant: ["tabular-nums"] }}>{formatPriceUsd(quote.data.token.priceUsd)}</Txt>
          <Txt variant="caption" muted>{`Quote at ${quote.data.asOf}`}</Txt>
          <PoweredByCoingecko />
        </> : null}
        {quote.error ? <Button title="Retry token lookup" onPress={() => void quote.refetch()} /> : null}
        {mint ? <Button title="Check token safety" variant="secondary" onPress={() => router.setParams({ section: "safety" })} /> : null}
        {mint ? <TokenAlertButton address={mint} roomId={roomId} name={quote.data?.token.symbol ?? undefined} /> : null}
      </View>
    </Screen>
  );
}
