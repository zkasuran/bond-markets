import { useCallback, useMemo, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Platform, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import type { BondNode } from "@/model/node";
import type { TokenCardSnapshot } from "@/model/token-card";
import { buildForest, flattenForRender } from "@/model/thread";
import { useBond } from "@/state/store";
import { useWallet } from "@/solana/store";
import { useTokens } from "@/theme";
import { useLargeText } from "@/hooks/use-large-text";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/ui/Avatar";
import { PresenceDot } from "@/components/ui/PresenceDot";
import { ThreadList } from "@/components/thread/ThreadList";
import { RoomStarters } from "@/components/thread/RoomStarters";
import { RoomComposer } from "@/components/thread/RoomComposer";
import { PaySheet } from "@/components/thread/PaySheet";
import type { FiatAmount } from "@/settle/fiat";
import { billMembers } from "@/settle/ledger";
import { lastPaymentCounterparty } from "@/components/thread/receipt";
import { PressableScale } from "@/components/motion/PressableScale";
import { useAndroidKeyboardInset } from "@/hooks/use-keyboard-inset";
import { SharePnlButton } from "@/market/pnl/SharePnlButton";
import { RoomWatchlist } from "@/market/RoomWatchlist";
import { scoutSafetyDraft } from "@/market/safety/scout-draft";
import { useRoomSync } from "@/rooms/use-room-sync";

const EMPTY: never[] = [];

/**
 * A roomId arrives from a deep link as untrusted input. expo-router returns a repeated query
 * param as an array, so collapse an array to its first value, trim it, then accept it only when
 * it has the shape of an id this app mints (a 26 char Crockford base32 ULID). Anything else
 * returns "" so the screen treats it as no room, never as a live id to open a socket for.
 */
export function normalizeRoomId(raw: string | string[] | undefined): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const value = (first ?? "").trim();
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(value) ? value : "";
}

/**
 * Scope a recovery boundary to this screen. A room renders synced message nodes from other
 * devices, the content the app trusts least, so a render throw here is contained to the room
 * while the rest of Bond (tabs, other rooms, the lock) stays mounted. expo-router renders this
 * exported ErrorBoundary in place of the screen when its subtree throws, instead of letting the
 * throw bubble to the single root boundary and blank the whole app.
 */
export function ErrorBoundary({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  const { c, space, radius } = useTokens();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, alignItems: "center", justifyContent: "center", padding: space[6], gap: space[4] }}>
      <View style={{ width: 64, height: 64, borderRadius: radius.pill, backgroundColor: c.tamperedSoft, alignItems: "center", justifyContent: "center" }}>
        <Ionicons name="warning-outline" size={30} color={c.tampered} />
      </View>
      <Txt variant="title" style={{ textAlign: "center" }}>This room hit an error</Txt>
      <Txt variant="body" muted style={{ textAlign: "center" }}>The rest of Bond is fine. Try again or go back.</Txt>
      <Txt variant="mono" faint selectable style={{ textAlign: "center" }}>{String(error?.message ?? error)}</Txt>
      <Button title="Try again" variant="primary" onPress={() => void retry()} />
    </View>
  );
}

export default function RoomScreen() {
  const keyboardInset = useAndroidKeyboardInset();
  const largeText = useLargeText();
  const { c, space } = useTokens();
  const { roomId, safetyMint, safetyDraftId } = useLocalSearchParams<{ roomId: string; safetyMint?: string; safetyDraftId?: string }>();
  const rid = normalizeRoomId(roomId);
  const router = useRouter();
  const back = () => router.canGoBack() ? router.back() : router.replace("/");

  const room = useBond((s) => s.rooms.find((r) => r.id === rid));
  const ready = useBond((s) => s.ready);
  const nodes = useBond((s) => s.nodes[rid]) ?? EMPTY;
  const members = useBond((s) => s.members[rid]) ?? EMPTY;
  const streaming = useBond((s) => s.streaming);
  const walletAddress = useWallet((s) => s.connectedAddress);
  const selfDid = useBond((s) => s.identity?.did);

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [replyTo, setReplyTo] = useState<BondNode | null>(null);
  const [payDraft, setPayDraft] = useState<{ initialSplit?: { amount: string; currency: string } } | null>(null);
  const people = useMemo(() => payDraft ? billMembers(members, nodes) : [], [payDraft, members, nodes]);
  // Nodes already in the room when it opened render in place; only new ones animate in,
  // so opening a long thread is instant and a fresh message still lands with life.
  const [initialIds] = useState(() => new Set(nodes.map((n) => n.id)));

  useRoomSync(room?.id);

  const forest = useMemo(() => buildForest(nodes), [nodes]);
  const rows = useMemo(() => flattenForRender(forest, collapsed), [forest, collapsed]);
  const agents = members.filter((m) => m.kind === "agent");
  const initialDraft = scoutSafetyDraft(safetyMint, agents);
  const humans = members.length - agents.length;
  const activeReply = nodes.find((node) => streaming[node.id]);
  const defaultRecipient = useMemo(
    () => lastPaymentCounterparty(nodes, walletAddress),
    [nodes, walletAddress],
  );

  const send = async (body: string, mentions: string[], tokenCard?: TokenCardSnapshot) => {
    const parentId = replyTo?.id ?? null;
    await useBond.getState().postText(rid, parentId, body, mentions, { tokenCard, waitForReplies: false });
    setReplyTo((current) => current?.id === parentId ? null : current);
  };

  const sendPayment = async (toAddress: string, uiAmount: string, memo?: string, fiat?: FiatAmount) => {
    const parentId = replyTo?.id ?? null;
    await useBond.getState().sendPayment(rid, parentId, toAddress, uiAmount, memo, fiat ? { fiat } : undefined);
    setReplyTo(null);
  };

  // flattenForRender uses a !id override to open a branch collapsed by its author.
  const showReplies = useCallback((id: string) => setCollapsed((s) => new Set(s).add("!" + id)), []);

  const iconButton = { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceAlt } as const;

  // A link to a room this device does not have (removed, or a bad id) must not open an empty,
  // writable room. Wait for the store to load, then say so, like room settings does.
  if (ready && !room) {
    return (
      <Screen edges={["top", "bottom"]}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space[6], gap: space[2] }}>
          <Ionicons name="help-circle-outline" size={40} color={c.textFaint} />
          <Txt variant="heading">Room not found</Txt>
          <Txt variant="body" muted style={{ textAlign: "center" }}>
            This room is not on this device. Go back and pick one of your rooms.
          </Txt>
          <Button
            title="Back to rooms"
            variant="secondary"
            onPress={back}
            style={{ marginTop: space[2] }}
          />
        </View>
      </Screen>
    );
  }

  return (
    <Screen edges={["top", "bottom"]}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: space[3],
          paddingHorizontal: space[3],
          paddingTop: space[1],
          paddingBottom: space[3],
          borderBottomWidth: 1,
          borderBottomColor: c.border,
          backgroundColor: c.bg,
        }}
      >
        <PressableScale onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={iconButton}>
          <Ionicons name="chevron-back" size={22} color={c.text} />
        </PressableScale>
        <View style={{ flex: 1 }}>
          <Txt variant="heading" accessibilityRole="header" numberOfLines={largeText ? undefined : 1}>{room?.title ?? "Room"}</Txt>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {agents.length > 0 ? <PresenceDot color={activeReply ? c.agent : c.online} size={6} live busy={!!activeReply} /> : null}
            <Txt variant="caption" faint style={{ flexShrink: 1 }}>
              {activeReply
                ? `${activeReply.author.displayName} is working…`
                : `${humans} ${humans === 1 ? "human" : "humans"} · ${agents.length} ${agents.length === 1 ? "agent" : "agents"}`}
            </Txt>
          </View>
        </View>
        {!largeText && <View style={{ flexDirection: "row" }}>
          {members.slice(0, 3).map((m, i) => (
            <View key={m.did} style={{ marginLeft: i === 0 ? 0 : -9 }}>
              <Avatar did={m.did} name={m.displayName} kind={m.kind} size={26} ring={c.bg} />
            </View>
          ))}
        </View>}
        {room ? <PressableScale accessibilityRole="button" accessibilityLabel="Room calls"
          onPress={() => router.push({ pathname: "/room/[roomId]/calls", params: { roomId: rid } })}
          style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: space[2] }}>
          <Txt variant="callout" color={c.brand}>Calls</Txt>
        </PressableScale> : null}
        <PressableScale
          onPress={() => router.push({ pathname: "/room/[roomId]/settings", params: { roomId: rid } })}
          accessibilityRole="button"
          accessibilityLabel="Room settings"
          style={iconButton}
        >
          <Ionicons name="options-outline" size={19} color={c.textMuted} />
        </PressableScale>
      </View>

      {room ? <RoomWatchlist key={rid} roomId={rid} nodes={nodes} /> : null}

      <KeyboardAvoidingView
        style={{ flex: 1, paddingBottom: keyboardInset }}
        // iOS only: Android is edge-to-edge, where this under-measures, so Android pads
        // by the measured keyboard height instead (useAndroidKeyboardInset).
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        enabled={Platform.OS === "ios"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 8 : 0}
      >
        <ThreadList key={`thread:${rid}`} rows={rows} nodes={nodes} initialIds={initialIds} streaming={streaming} onReply={setReplyTo} onToggleCollapse={showReplies}>
          <RoomStarters agents={agents} marketSetup={!!room?.marketPreset} walletAddress={walletAddress} onSend={send} />
        </ThreadList>

        {room ? <SharePnlButton key={`share-pnl:${rid}`} roomId={rid} parentId={replyTo?.id ?? null}
          onShared={() => setReplyTo((current) => current === replyTo ? null : current)} /> : null}
        <RoomComposer
          key={initialDraft ? `${rid}:scout:${safetyDraftId ?? initialDraft.textOnlyMint}` : rid}
          roomId={rid}
          agents={agents}
          initialDraft={initialDraft}
          replyingTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSend={send}
          onSplit={(initialSplit) => setPayDraft({ initialSplit })}
          onRequestPay={() => {
            // Close the message keyboard first, so it does not come back over the receipt
            // card when the pay sheet closes.
            Keyboard.dismiss();
            setPayDraft({});
          }}
        />
      </KeyboardAvoidingView>

      {payDraft ? <PaySheet
        visible
        initialSplit={payDraft.initialSplit}
        defaultRecipient={defaultRecipient}
        selfAddress={walletAddress}
        members={people}
        selfDid={selfDid}
        onSplit={async (bill) => {
          await useBond.getState().postSettle(rid, replyTo?.id ?? null, bill);
          setReplyTo(null);
        }}
        onSubmit={sendPayment}
        onClose={() => setPayDraft(null)}
      /> : null}
    </Screen>
  );
}
