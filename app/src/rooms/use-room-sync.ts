import { useEffect } from "react";
import { useBond } from "../state/store";

const openScreens = new Map<string, number>();

/** A Scout draft can open over the same room. Keep the socket until both screens close. */
export function useRoomSync(roomId: string | undefined) {
  useEffect(() => {
    if (!roomId) return;
    const bond = useBond.getState();
    const count = openScreens.get(roomId) ?? 0;
    openScreens.set(roomId, count + 1);
    if (count === 0) void bond.openRoomSync(roomId);
    return () => {
      const remaining = (openScreens.get(roomId) ?? 1) - 1;
      if (remaining > 0) openScreens.set(roomId, remaining);
      else {
        openScreens.delete(roomId);
        bond.closeRoomSync(roomId);
      }
    };
  }, [roomId]);
}
