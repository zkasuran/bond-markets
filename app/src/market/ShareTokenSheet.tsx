import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import type { StockCardPayload } from "@/model/stock-card";
import { tokenCardSnapshot } from "@/model/token-card";
import { watchSymbol } from "@/model/watch";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { useMarketSession } from "./hooks";
import { marketTokenLabel, type MarketRowToken } from "./MarketTokenRow";

type ShareTarget = { token: MarketRowToken; stock?: never } | { stock: StockCardPayload; token?: never };

export function ShareTokenSheet(props: ShareTarget & { initialRoomId?: string; onClose: () => void }) {
  const { stock, initialRoomId, onClose } = props;
  const token = stock ? stock.market : props.token;
  const { c, radius, space } = useTokens();
  const router = useRouter();
  const { client } = useMarketSession();
  const rooms = useBond((s) => s.rooms);
  const [selected, setSelected] = useState(initialRoomId ?? (rooms.length === 1 ? rooms[0].id : null));
  const [busy, setBusy] = useState<"share" | "watch" | null>(null);
  const [error, setError] = useState<string>();
  const sending = useRef(false);
  const roomId = rooms.find(({ id }) => id === selected)?.id;

  function dismiss() {
    if (!sending.current) onClose();
  }

  async function submit(action: "share" | "watch") {
    if (!roomId || sending.current) return;
    sending.current = true;
    setBusy(action);
    setError(undefined);
    const bond = useBond.getState();
    let opened = false;
    try {
      const quote = action === "share" && !stock ? await client.token(token.address).catch(() => null) : null;
      opened = await bond.openRoomSync(roomId);
      if (action === "watch") {
        await bond.postWatch(roomId, { action: "add", address: token.address, symbol: watchSymbol(token.symbol) });
      } else if (stock) {
        await bond.postStockCard(roomId, stock);
      } else {
        const snapshot = quote && tokenCardSnapshot(quote);
        await bond.postText(roomId, null, snapshot ? "" : `Solana mint: \`${token.address}\``, undefined, {
          tokenCard: snapshot ?? undefined, waitForReplies: false,
        });
      }
    } catch {
      if (opened) bond.closeRoomSync(roomId);
      setError("Could not post to this room. Check your connection and try again.");
      return;
    } finally {
      sending.current = false;
      setBusy(null);
    }
    onClose();
    if (roomId !== initialRoomId) router.navigate({ pathname: "/room/[roomId]", params: { roomId } });
  }

  return (
    <Modal transparent onRequestClose={dismiss}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={dismiss} style={{ flex: 1 }} />
        <ScrollView accessibilityViewIsModal keyboardShouldPersistTaps="handled"
          style={{ maxHeight: "92%", flexGrow: 0, backgroundColor: c.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}
          contentContainerStyle={{ padding: space[5], paddingBottom: space[7], gap: space[3] }}>
          <Txt variant="title" accessibilityRole="header">Share {stock ? `${stock.name} quote` : marketTokenLabel(token)}</Txt>
          <Txt variant="caption" muted>{rooms.length ? "Choose a room to post the token or add it to the room watchlist." : "Create a room first, then share this token from Market."}</Txt>
          <View accessibilityRole="radiogroup" accessibilityLabel="Room">
            {rooms.map((room) => (
              <Pressable
                key={room.id}
                accessibilityRole="radio"
                accessibilityLabel={room.title}
                accessibilityState={{ checked: selected === room.id, disabled: busy !== null }}
                disabled={busy !== null}
                onPress={() => setSelected(room.id)}
                style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: space[3], borderBottomWidth: 1, borderColor: c.border, backgroundColor: selected === room.id ? c.brandSoft : c.surface }}
              >
                <Txt variant="callout">{room.title}</Txt>
              </Pressable>
            ))}
          </View>
          {error ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{error}</Txt> : null}
          {rooms.length ? (
            <>
              <Button title="Share to room" disabled={!roomId || busy !== null} loading={busy === "share"} onPress={() => void submit("share")} />
              <Button title="Add to room watchlist" variant="secondary" disabled={!roomId || busy !== null} loading={busy === "watch"} onPress={() => void submit("watch")} />
            </>
          ) : null}
          <Button title="Close" variant="ghost" disabled={busy !== null} onPress={dismiss} />
        </ScrollView>
      </View>
    </Modal>
  );
}
