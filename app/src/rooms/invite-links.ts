import { APP_IDENTITY } from "../constants/app-identity";

export interface RoomInviteLink { roomId: string; token: string }
export const MAX_INVITE_LINK_LENGTH = 512;
const ROOM = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const TOKEN = /^bi1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;

function httpsOrigin(): string {
  const gateway = process.env.EXPO_PUBLIC_BOND_GATEWAY;
  return new URL(gateway?.startsWith("https://") ? gateway : APP_IDENTITY.uri).origin;
}

export function inviteParams(room: unknown, token: unknown): RoomInviteLink | null {
  return typeof room === "string" && ROOM.test(room) && typeof token === "string" && TOKEN.test(token)
    ? { roomId: room, token } : null;
}

export function inviteLinks({ roomId, token }: RoomInviteLink) {
  const path = `join/${roomId}?t=${token}`;
  return { native: `bondmarkets://${path}`, web: `${httpsOrigin()}/${path}` };
}

/** Only the two forms we share. The scanned host never selects a gateway for the device session. */
export function parseInviteLink(raw: string): RoomInviteLink | null {
  if (raw.length > MAX_INVITE_LINK_LENGTH) return null;
  const link = raw.trim();
  for (const prefix of ["bondmarkets://join/", `${httpsOrigin()}/join/`]) {
    if (link.startsWith(prefix)) {
      const fields = link.slice(prefix.length).split("?t=");
      return fields.length === 2 ? inviteParams(fields[0], fields[1]) : null;
    }
  }
  return null;
}

export function joinRoute({ roomId, token }: RoomInviteLink) {
  return { pathname: "/join/[room]" as const, params: { room: roomId, t: token } };
}
