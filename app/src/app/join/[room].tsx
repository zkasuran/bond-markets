import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { SkrInviteError } from "@/rooms/invite-api";
import { inviteParams, type RoomInviteLink } from "@/rooms/invite-links";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";

function ConfirmJoin({ link }: { link: RoomInviteLink | null }) {
  const { c, space } = useTokens();
  const router = useRouter();
  const ready = useBond((s) => s.ready && s.onboarded);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const joining = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function join() {
    if (!link || !ready || joining.current) return;
    joining.current = true;
    setBusy(true);
    setError(null);
    try {
      const room = await useBond.getState().joinRoom(link);
      if (mounted.current) router.replace({ pathname: "/room/[roomId]", params: { roomId: room.id } });
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e : new Error("Could not join the room. Try again."));
    } finally {
      joining.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <Screen padded>
      <View style={{ flex: 1, justifyContent: "center", gap: space[4] }}>
        <Txt variant="label" color={c.brand}>Bond Markets</Txt>
        <Txt variant="title">{link ? "Room invite" : "Invalid invite"}</Txt>
        <Txt variant="body" muted>{link ? "Join with your device identity to open the shared thread." : "Ask the room owner to send you a complete invite link."}</Txt>
        {link ? <Txt variant="mono" faint selectable>Room {link.roomId}</Txt> : null}
        {error ? <Txt variant="callout" color={c.tampered} accessibilityRole="alert">{error.message}</Txt> : null}
        {error instanceof SkrInviteError && error.code === "skr_binding_required" ? (
          <Button title="Open Wallet" variant="secondary" onPress={() => router.push("/wallet")} />
        ) : null}
        {link ? <Button title="Join room" disabled={!ready} loading={busy} onPress={join} /> : null}
        <Button title="Back to rooms" variant="secondary" onPress={() => router.replace("/")} />
      </View>
    </Screen>
  );
}

export default function JoinInvite() {
  const { room, t } = useLocalSearchParams();
  const link = inviteParams(room, t);
  return <ConfirmJoin key={link ? `${link.roomId}:${link.token}` : "invalid"} link={link} />;
}
