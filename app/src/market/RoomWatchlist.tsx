import { useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { FlatList, Pressable, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import type { BondNode } from "@/model/node";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { marketTokenLabel, MarketTokenRow, type MarketRowToken } from "./MarketTokenRow";
import { PoweredByCoingecko } from "./PoweredByCoingecko";
import { roomWatchlist } from "./room-watchlist";
import { ShareTokenSheet } from "./ShareTokenSheet";

export function RoomWatchlist({ roomId, nodes }: { roomId: string; nodes: readonly BondNode[] }) {
  const router = useRouter();
  const { c, radius, space } = useTokens();
  const postWatch = useBond((s) => s.postWatch);
  const tokens = useMemo(() => roomWatchlist(roomId, nodes), [roomId, nodes]);
  const [shared, setShared] = useState<MarketRowToken>();
  const [error, setError] = useState<string>();

  return (
    <View style={{ gap: space[1], paddingHorizontal: space[4], paddingBottom: space[2], borderBottomWidth: 1, borderBottomColor: c.border }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space[2] }}>
        <Txt variant="label" accessibilityRole="header">{tokens.length ? `Room watchlist (${tokens.length})` : "Room watchlist"}</Txt>
        <Pressable accessibilityRole="button" onPress={() => router.navigate("/(tabs)/markets")} style={{ minHeight: 44, justifyContent: "center" }}>
          <Txt variant="caption" color={c.verified}>Find tokens</Txt>
        </Pressable>
      </View>
      {tokens.length ? (
        <FlatList
          horizontal
          data={tokens}
          keyExtractor={({ address }) => address}
          initialNumToRender={4}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: space[2] }}
          renderItem={({ item }) => (
            <View style={{ width: 216, paddingLeft: space[2], backgroundColor: c.surfaceAlt, borderRadius: radius.md }}>
              <MarketTokenRow token={item} onShare={setShared} action={{
                icon: "close", label: `Remove ${marketTokenLabel(item)} from the room watchlist`,
                onPress: () => {
                  setError(undefined);
                  void postWatch(roomId, { action: "remove", address: item.address }).catch(() => {
                    setError("Could not remove the token. Try again.");
                  });
                },
              }} />
            </View>
          )}
        />
      ) : <Txt variant="caption" muted>Use Share in Market to add a token here.</Txt>}
      {error ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{error}</Txt> : null}
      <PoweredByCoingecko />
      {shared ? <ShareTokenSheet token={shared} initialRoomId={roomId} onClose={() => setShared(undefined)} /> : null}
    </View>
  );
}
