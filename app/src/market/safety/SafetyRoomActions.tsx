import { useRef, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { ulid } from "ulidx";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { safetyCardSnapshot, type SafetyCardPayload } from "@/model/safety-card";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import type { MarketSafetyResponse } from "../contracts";
import { addRoomScout, findRoomScout } from "./scout-draft";

type Picker = { action: "share"; snapshot: SafetyCardPayload } | { action: "scout" };

export function SafetyRoomActions({ report, sourceRoomId }: { report: MarketSafetyResponse; sourceRoomId?: string }) {
  const { c, radius, space } = useTokens();
  const router = useRouter();
  const rooms = useBond((bond) => bond.rooms);
  const members = useBond((bond) => bond.members);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pendingRoom, setPendingRoom] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const submitting = useRef(false);

  function openScoutDraft(roomId: string) {
    const target = { pathname: "/room/[roomId]", params: { roomId, safetyMint: report.address } } as const;
    if (roomId === sourceRoomId) {
      // Reuse the existing room but start a fresh draft even on a second check of the same mint.
      router.dismissTo({ ...target, params: { ...target.params, safetyDraftId: ulid() } });
    } else {
      router.push(target);
    }
  }

  function askRoom() {
    setError(undefined);
    const snapshot = safetyCardSnapshot(report);
    if (snapshot) setPicker({ action: "share", snapshot });
    else setError("Refresh the safety check before sharing it.");
  }

  function askScout() {
    setError(undefined);
    const scoutRooms = rooms.filter(({ id }) => findRoomScout(members[id]));
    const source = scoutRooms.find(({ id }) => id === sourceRoomId);
    if (source) openScoutDraft(source.id);
    else if (scoutRooms.length === 1) openScoutDraft(scoutRooms[0].id);
    else setPicker({ action: "scout" });
  }

  function cancel() {
    if (submitting.current) return;
    setError(undefined);
    setPicker(null);
  }

  async function pickRoom(roomId: string) {
    if (!picker || submitting.current) return;
    submitting.current = true;
    setError(undefined);
    setPendingRoom(roomId);
    const bond = useBond.getState();
    try {
      if (!bond.rooms.some(({ id }) => id === roomId)) throw new Error("That room is no longer on this device. Pick another room.");
      if (picker.action === "share") {
        await bond.postSafetyCard(roomId, picker.snapshot);
      } else if (!findRoomScout(bond.members[roomId])) {
        await addRoomScout(roomId, bond);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not open this room. Try again.");
      return;
    } finally {
      submitting.current = false;
      setPendingRoom(null);
    }
    setPicker(null);
    if (picker.action === "scout") openScoutDraft(roomId);
    else router.navigate({ pathname: "/room/[roomId]", params: { roomId } });
  }

  return (
    <View style={{ gap: space[2] }}>
      <Button title="Ask the room" onPress={askRoom} />
      <Button title="Ask @scout" variant="secondary" onPress={askScout} />
      {!picker && error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>{error}</Txt> : null}
      {picker ? (
        <Modal transparent onRequestClose={cancel}>
          <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end" }}>
            <ScrollView accessibilityViewIsModal style={{ maxHeight: "92%", flexGrow: 0,
              borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, backgroundColor: c.surface }}
              contentContainerStyle={{ gap: space[3], padding: space[5], paddingBottom: space[7] }}>
              <Txt variant="title" accessibilityRole="header">Choose a room</Txt>
              <Txt variant="caption" muted>
                {picker.action === "share" ? "Pick where to post this safety card." : "Pick where to draft your question for @scout."}
              </Txt>
              {rooms.length ? (
                <View style={{ gap: space[2] }}>
                  {rooms.map(({ id, title }) => (
                    <Button key={id} title={picker.action === "scout" && !findRoomScout(members[id]) ? `Add @scout to ${title}` : title}
                      variant="secondary" onPress={() => void pickRoom(id)} loading={pendingRoom === id} disabled={pendingRoom !== null} />
                  ))}
                </View>
              ) : <Txt variant="caption" muted>Create or join a room first.</Txt>}
              {error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>{error}</Txt> : null}
              <Button title="Cancel" variant="ghost" onPress={cancel} disabled={pendingRoom !== null} />
            </ScrollView>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}
