import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { RoomLeaderboard } from "@/calls/RoomLeaderboard";
import { Button } from "@/components/ui/Button";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { TokenSkeleton } from "@/market/token-detail/TokenDataBlock";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";

export default function RoomCallsScreen() {
  const { roomId } = useLocalSearchParams();
  const id = (Array.isArray(roomId) ? roomId[0] : roomId)?.trim();
  const room = useBond((s) => s.rooms.find((r) => r.id === id));
  const ready = useBond((s) => s.ready);
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const router = useRouter();
  const { c, space } = useTokens();

  return (
    <Screen>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], paddingRight: space[4], borderBottomWidth: 1, borderBottomColor: c.border }}>
        <Button title="Back" variant="ghost" onPress={() => router.canGoBack() ? router.back() : router.replace("/")} />
        <View style={{ flex: 1 }}>
          {room ? <Txt variant="caption" muted numberOfLines={1}>{room.title}</Txt> : null}
          <Txt variant="heading" accessibilityRole="header">Calls</Txt>
        </View>
      </View>
      {!ready ? <TokenSkeleton label="Loading room" height={80} /> : room && did && secretKey ? (
        <RoomLeaderboard key={`${room.id}:${did}`} roomId={room.id} signer={{ did, secretKey }} />
      ) : <View style={{ padding: space[4] }}>
        <Txt>{room ? "Open your device identity to see room calls." : "Room not found. Go back and pick one of your rooms."}</Txt>
      </View>}
    </Screen>
  );
}
