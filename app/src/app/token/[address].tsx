import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { Screen } from "@/components/ui/Screen";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { isSolanaAddress } from "@/market/reference";
import { TokenDetail } from "@/market/token-detail/TokenDetail";
import { TokenSafety } from "@/scan/TokenSafety";
import { useTokens } from "@/theme";

export default function TokenScreen() {
  const { address, section, roomId, room, parentId } = useLocalSearchParams();
  const mint = isSolanaAddress(address) ? address : null;
  const sourceRoom = roomId ?? room;
  const router = useRouter();
  const { space } = useTokens();
  if (section === "safety") return <TokenSafety address={mint} roomId={typeof roomId === "string" ? roomId : undefined} />;

  return (
    <Screen>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2], paddingRight: space[4] }}>
        <Button title="Back" variant="ghost" onPress={() => router.canGoBack() ? router.back() : router.replace("/")} />
        <Txt variant="label" muted>Solana market</Txt>
      </View>
      <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }}>
        {mint ? (
          <TokenDetail
            key={mint}
            address={mint}
            roomId={typeof sourceRoom === "string" ? sourceRoom : undefined}
            parentId={typeof parentId === "string" ? parentId : undefined}
            onCallPosted={(target) => router.dismissTo({ pathname: "/room/[roomId]", params: { roomId: target } })}
            onCheckSafety={() => router.setParams({ section: "safety" })}
          />
        ) : (
          <View style={{ gap: space[2] }}>
            <Txt variant="title">Invalid token address</Txt>
            <Txt variant="body" muted>Check the Solana mint and open the token again.</Txt>
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}
