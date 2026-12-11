import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { CallAction } from "@/calls/CallSheet";
import { Screen } from "@/components/ui/Screen";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { formatPriceUsd } from "@/market/format";
import { useMarketToken } from "@/market/hooks";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { isSolanaAddress } from "@/market/reference";
import { TokenSafety } from "@/scan/TokenSafety";
import { useTokens } from "@/theme";

export default function TokenScreen() {
  const { address, section, roomId, parentId } = useLocalSearchParams<{ address: string; section?: string; roomId?: string; parentId?: string }>();
  const mint = isSolanaAddress(address) ? address : null;
  return section === "safety" ? <TokenSafety address={mint} /> : <TokenDetails mint={mint}
    roomId={typeof roomId === "string" ? roomId : undefined} parentId={typeof parentId === "string" ? parentId : undefined} />;
}

function TokenDetails({ mint, roomId, parentId }: { mint: string | null; roomId?: string; parentId?: string }) {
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
        {mint ? <CallAction token={mint} symbol={quote.data?.token.symbol} roomId={roomId} parentId={parentId}
          onPosted={(target) => router.dismissTo({ pathname: "/room/[roomId]", params: { roomId: target } })} /> : null}
        {mint ? <Button title="Check token safety" variant="secondary" onPress={() => router.setParams({ section: "safety" })} /> : null}
      </View>
    </Screen>
  );
}
