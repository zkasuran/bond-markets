import { useRef, useState } from "react";
import { Keyboard, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { formatPriceUsd } from "@/market/format";
import { useMarketPrices } from "@/market/hooks";
import { MarketAsOf } from "@/market/MarketAsOf";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { callClusterLabel, MAX_CALL_NOTE_LENGTH, type CallDirection, type CallHorizon, type CallNodePayload } from "@/model/call";
import { WalletConnectButton } from "@/solana/WalletConnectButton";
import { useWallet } from "@/solana/store";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { CallChoice } from "./CallChoice";
import { CallExplorerLink } from "./CallReceipt";
import { isRecentCallQuote, signCall } from "./sign-call";
import { callVerificationOptions } from "./verification";

interface CallActionProps {
  token: string;
  symbol?: string | null;
  roomId?: string;
  parentId?: string;
  onPosted?: (roomId: string) => void;
}

export function CallAction(props: CallActionProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button title="Call it" testID="open-call-sheet" variant="secondary" loading={busy} onPress={() => setOpen(true)} />
      {open ? <CallSheet {...props} busy={busy} setBusy={setBusy} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function CallSheet({ token, symbol, roomId, parentId, onPosted, initialDirection = "up", initialHorizon = "24h", busy, setBusy, onClose }: CallActionProps & {
  initialDirection?: CallDirection;
  initialHorizon?: CallHorizon;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onClose: () => void;
}) {
  const { c, space, radius, font } = useTokens();
  const client = useQueryClient();
  const cluster = useBond((s) => s.callCluster);
  const rooms = useBond((s) => s.rooms);
  const walletReady = useWallet((s) => s.available && !!s.connectedAddress && !!s.authToken);
  const [direction, setDirection] = useState<CallDirection>(initialDirection);
  const [horizon, setHorizon] = useState<CallHorizon>(initialHorizon);
  const [note, setNote] = useState("");
  const [selectedRoom, setSelectedRoom] = useState<string>();
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<CallNodePayload | null>(null);
  const submitting = useRef(false);
  const quote = useMarketPrices([token]);
  const price = quote.data?.prices.find((item) => item.address === token)?.priceUsd;
  const at = quote.data?.asOf ?? "";
  const recent = isRecentCallQuote(price, at);
  const canSign = walletReady && !quote.isError && !quote.data?.stale && recent;
  const sourceRoom = rooms.find((item) => item.id === roomId);
  const room = sourceRoom ?? (rooms.length === 1 ? rooms[0] : rooms.find((item) => item.id === selectedRoom));

  const submit = async () => {
    if (submitting.current || (!sent && (!room || !canSign || price === undefined))) return;
    submitting.current = true;
    setError(undefined);
    setBusy(true);
    Keyboard.dismiss();
    const bond = useBond.getState();
    let openedRoom: string | undefined;
    try {
      const { identity, secretKey, storage } = bond;
      if (!identity || !secretKey || !storage) throw new Error("Wait for Bond to be ready and try again.");
      let payload = sent;
      if (!payload && room && price !== undefined) {
        payload = await signCall({ room: room.id, token, symbol: symbol ?? undefined, direction, horizon,
          entryPriceUsd: price, entryAt: at, note }, identity.did, cluster);
        if (!payload) {
          setError("Signing cancelled. No call was posted.");
          return;
        }
        // Keep the signature available if the room write fails. Retry only that write.
        setSent(payload);
      }
      if (!payload) return;
      // A token detail can post to a room that has no screen or socket open yet.
      if (onPosted && await bond.openRoomSync(payload.call.room).catch(() => false)) openedRoom = payload.call.room;
      const node = await bond.postCall(payload, payload.call.room === roomId ? parentId : undefined);
      void client.prefetchQuery(callVerificationOptions(node.payload, { did: identity.did, secretKey }, node.author.seekerAttestation));
      onClose();
      onPosted?.(node.roomId);
    } catch (cause) {
      if (openedRoom) bond.closeRoomSync(openedRoom);
      setError(cause instanceof Error ? cause.message : "Could not post the call. Try again.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const displayRoom = rooms.find((item) => item.id === (sent?.call.room ?? room?.id));
  const close = () => { if (!submitting.current) onClose(); };
  return (
    // Let Bond's PIN sheet and the external wallet take over during signing.
    <Modal visible={!busy} transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <Pressable accessible={false} focusable={false} importantForAccessibility="no" style={{ flex: 1 }} onPress={close} />
        <ScrollView accessibilityViewIsModal keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0, maxHeight: "92%", backgroundColor: c.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}
          contentContainerStyle={{ padding: space[5], paddingBottom: space[7], gap: space[3] }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[2] }}>
            <View style={{ flex: 1 }}>
              <Txt variant="title" accessibilityRole="header">Call it</Txt>
              <Txt variant="callout">{symbol || "Solana token"}</Txt>
              <Txt variant="mono" muted>{`${token.slice(0, 6)}…${token.slice(-4)}`}</Txt>
            </View>
            <Button title="Close" variant="ghost" onPress={close} />
          </View>

          {sent ? <>
            <Txt>Save the submitted call receipt{displayRoom ? ` to ${displayRoom.title}` : ""}.</Txt>
            <CallExplorerLink signature={sent.signature} cluster={sent.cluster} />
          </> : <>
            <Txt variant="label" muted>Direction</Txt>
            <View accessibilityRole="radiogroup" accessibilityLabel="Direction" style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
              <CallChoice label="Up" selected={direction === "up"} onPress={() => setDirection("up")} />
              <CallChoice label="Down" selected={direction === "down"} onPress={() => setDirection("down")} />
            </View>
            <Txt variant="label" muted>Horizon</Txt>
            <View accessibilityRole="radiogroup" accessibilityLabel="Horizon" style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
              <CallChoice label="24h" selected={horizon === "24h"} onPress={() => setHorizon("24h")} />
              <CallChoice label="7d" selected={horizon === "7d"} onPress={() => setHorizon("7d")} />
            </View>

            <Txt variant="label" muted>Room</Txt>
            {sourceRoom || rooms.length === 1 ? <Txt>{room?.title}</Txt> : rooms.length === 0 ? (
              <Txt variant="caption" color={c.warning}>Create a room from the Rooms tab to post calls.</Txt>
            ) : rooms.map((item) => (
              <CallChoice key={item.id} label={item.title} selected={room?.id === item.id} onPress={() => setSelectedRoom(item.id)} />
            ))}

            <TextInput testID="call-note" accessibilityLabel="Note (optional)" placeholder="Note (optional)"
              placeholderTextColor={c.textFaint} maxLength={MAX_CALL_NOTE_LENGTH} value={note} onChangeText={setNote}
              style={{ minHeight: 44, borderRadius: radius.md, borderWidth: 1, borderColor: c.border,
                paddingHorizontal: space[3], fontFamily: font.sans, color: c.text, backgroundColor: c.surfaceAlt }} />
            <View style={{ gap: space[1] }}>
              {quote.isPending ? <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading entry quote" style={{ width: "45%", height: 20, backgroundColor: c.surfaceSunken, borderRadius: radius.sm }} /> : (
                <Txt variant="callout" style={{ fontVariant: ["tabular-nums"] }}>{`Quote ${formatPriceUsd(price)}`}</Txt>
              )}
              {at ? <MarketAsOf asOf={at} cached={quote.data?.stale || quote.isError || !recent} /> : null}
              {quote.error ? <Txt variant="caption" color={c.warning} accessibilityLiveRegion="polite">{quote.error.message}</Txt> : null}
              {!quote.isPending && !quote.error && (!recent || quote.data?.stale) ? (
                <Txt variant="caption" color={c.warning}>Refresh the entry quote before signing.</Txt>
              ) : null}
              <PoweredByCoingecko />
              <Txt variant="caption" color={c.brand} accessibilityRole="button" onPress={() => void quote.refetch()}>
                Refresh entry quote
              </Txt>
            </View>
            <Txt variant="caption" muted>{`Solana ${callClusterLabel(cluster)} · Network fee only. The entry price is set at block time.`}</Txt>
            {room && !walletReady ? <WalletConnectButton variant="secondary" /> : null}
          </>}
          {error ? <Txt variant="caption" color={c.tampered} accessibilityLiveRegion="polite">{error}</Txt> : null}
          <Button title={sent ? "Save call receipt" : "Sign and post call"} testID="submit-call" loading={busy}
            disabled={!sent && (!room || !canSign)} onPress={() => void submit()} />
        </ScrollView>
      </View>
    </Modal>
  );
}
