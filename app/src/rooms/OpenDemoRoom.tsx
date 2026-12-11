import { useRef, useState } from "react";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { MARKET_ROOM_TITLES } from "./market-room";

export function OpenDemoRoom() {
  const { c } = useTokens();
  const router = useRouter();
  const ready = useBond((s) => s.ready && s.onboarded);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function open() {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    try {
      const room = await useBond.getState().createRoom(MARKET_ROOM_TITLES.demo, "demo");
      router.push({ pathname: "/room/[roomId]", params: { roomId: room.id } });
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Button title="Open demo room" variant="secondary" style={{ alignSelf: "stretch" }} disabled={!ready} loading={busy} onPress={open} />
      {error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>Could not open the demo room. Try again.</Txt> : null}
    </>
  );
}
