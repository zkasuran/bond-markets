import { isSolanaAddress } from "../market/reference";
import { isAlertRoom } from "../model/alert";

const PREFIX = "bondmarkets://token/";

export function alertTokenLink(address: string, room: string): string | null {
  if (!isSolanaAddress(address) || !isAlertRoom(room)) return null;
  return `${PREFIX}${address}?room=${encodeURIComponent(room)}`;
}

export function alertTokenRoute(address: string, room: string) {
  return { pathname: "/token/[address]" as const, params: { address, room } };
}

/** Notification data can only select this token route. Never pass an arbitrary URL to the router. */
export function readAlertTokenLink(value: unknown): ReturnType<typeof alertTokenRoute> | null {
  if (typeof value !== "string" || value.length > 1_300 || !value.startsWith(PREFIX)) return null;
  const [address, encoded, extra] = value.slice(PREFIX.length).split("?room=");
  if (!encoded || extra !== undefined) return null;
  try {
    const room = decodeURIComponent(encoded);
    return alertTokenLink(address, room) === value ? alertTokenRoute(address, room) : null;
  } catch {
    return null;
  }
}
