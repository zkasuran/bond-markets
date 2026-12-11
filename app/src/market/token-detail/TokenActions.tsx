import { useRef, useState } from "react";
import { useRouter } from "expo-router";
import { Linking, Modal, ScrollView, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { tokenCardSnapshot } from "@/model/token-card";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { MarketClientError } from "../client";
import type { MarketTokenResponse } from "../contracts";

export function TokenActions({ quote, refreshQuote }: {
  quote: MarketTokenResponse;
  refreshQuote: () => Promise<MarketTokenResponse | undefined>;
}) {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  const rooms = useBond((state) => state.rooms);
  const [sharing, setSharing] = useState(false);
  const [pendingRoom, setPendingRoom] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState(false);
  const sending = useRef(false);
  const { token } = quote;

  function closeShare() {
    if (sending.current) return;
    setShareError(null);
    setSharing(false);
  }

  async function share(roomId: string) {
    if (sending.current) return;
    sending.current = true;
    setPendingRoom(roomId);
    setShareError(null);
    try {
      const latest = await refreshQuote();
      const snapshot = latest && tokenCardSnapshot(latest);
      if (!snapshot || snapshot.address !== token.address) {
        setShareError("A fresh quote is needed to share. Try again shortly.");
        return;
      }
      const bond = useBond.getState();
      if (!bond.rooms.some((room) => room.id === roomId)) {
        setShareError("That room is no longer on this device. Pick another room.");
        return;
      }
      await bond.postText(roomId, null, "", undefined, { tokenCard: snapshot, waitForReplies: false, connectRoom: true });
    } catch (error) {
      setShareError(error instanceof MarketClientError ? error.message : "Could not share this token. Try again.");
      return;
    } finally {
      sending.current = false;
      setPendingRoom(null);
    }
    setSharing(false);
    router.navigate({ pathname: "/room/[roomId]", params: { roomId } });
  }

  async function openGeckoTerminal() {
    setLinkError(false);
    try {
      const resource = token.topPool ? `pools/${token.topPool.address}` : `tokens/${token.address}`;
      await Linking.openURL(`https://www.geckoterminal.com/solana/${resource}`);
    } catch {
      setLinkError(true);
    }
  }

  return (
    <View style={{ gap: space[2] }}>
      <Button title="Share to a room" onPress={() => setSharing(true)} testID="token-share" />
      <Button title="Open on GeckoTerminal" variant="secondary" onPress={() => void openGeckoTerminal()} testID="token-geckoterminal" />
      {linkError ? <Txt variant="caption" color={c.tampered}>Could not open GeckoTerminal. Try again.</Txt> : null}
      {sharing ? (
        <Modal transparent onRequestClose={closeShare}>
          <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end" }}>
            <ScrollView accessibilityViewIsModal style={{ maxHeight: "92%", flexGrow: 0,
              borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, backgroundColor: c.surface }}
              contentContainerStyle={{ gap: space[3], padding: space[5], paddingBottom: space[7] }}>
              <Txt variant="title" accessibilityRole="header">Share to a room</Txt>
              {rooms.length > 0 ? (
                <View style={{ gap: space[2] }}>
                  {rooms.map((room) => (
                    <Button key={room.id} title={room.title} variant="secondary" onPress={() => void share(room.id)}
                      loading={pendingRoom === room.id} disabled={pendingRoom !== null} testID={`token-share-room-${room.id}`} />
                  ))}
                </View>
              ) : <Txt variant="caption" muted>Create or join a room first.</Txt>}
              {shareError ? <Txt variant="caption" color={c.tampered} accessibilityLiveRegion="polite">{shareError}</Txt> : null}
              <Button title="Cancel" variant="ghost" onPress={closeShare} disabled={pendingRoom !== null} />
            </ScrollView>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}
