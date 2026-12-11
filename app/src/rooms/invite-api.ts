import type { GatewayConfig } from "../bridge/adapter";
import { allowBearer, getStreamingFetch, joinUrl } from "../bridge/net";
import { didToPublicKey } from "../identity/keys";
import type { Room } from "../state/store";
import { inviteParams, type RoomInviteLink } from "./invite-links";

export interface IssuedInvite extends RoomInviteLink { expiresAt: number; maxUses: number }

const invalid = "The gateway returned an invalid invite. Ask the owner for a new link.";
const offline = "Could not reach the room gateway. Check your connection and try again.";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(invalid);
  return value as Record<string, unknown>;
}

async function post(config: GatewayConfig, path: string, body: object): Promise<Record<string, unknown>> {
  if (!allowBearer(config.baseUrl)) throw new Error("Use a secure room gateway to share invites.");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  async function request() {
    for (const refresh of [false, true]) {
      const session = await config.getToken?.({ refresh });
      if (!session || controller.signal.aborted) throw new Error(offline);
      const response = await getStreamingFetch()(joinUrl(config.baseUrl, path), {
        method: "POST", headers: { authorization: `Bearer ${session}`, "content-type": "application/json" },
        body: JSON.stringify(body), signal: controller.signal,
      }).catch(() => { throw new Error(offline); });
      if (response.ok) return record(await response.json());
      if (response.status === 401 && !refresh) continue;
      if ([400, 404, 410].includes(response.status)) throw new Error("This invite is invalid, expired or used up. Ask the owner for a new link.");
      if (response.status === 403) throw new Error("Only the room owner can share an invite.");
      if (response.status === 409) throw new Error("This room is full. Ask the owner about another room.");
      if (response.status === 429) throw new Error("Too many requests. Wait before creating or using another invite.");
      throw new Error(offline);
    }
    throw new Error(offline);
  }
  // Include device-session minting in the deadline. A late mint must not issue a POST.
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error(offline)); }, 20_000);
  });
  try { return await Promise.race([request(), timeout]); } finally { clearTimeout(timer!); }
}

export async function createInvite(config: GatewayConfig, room: Room, maxUses: number): Promise<IssuedInvite> {
  const data = await post(config, `rooms/${encodeURIComponent(room.id)}/invites`, {
    title: room.title.slice(0, 128), createdAt: room.createdAt, maxUses,
  });
  const link = inviteParams(data.roomId, data.token);
  if (!link || link.roomId !== room.id || data.maxUses !== maxUses ||
    typeof data.expiresAt !== "number" || !Number.isSafeInteger(data.expiresAt)) throw new Error(invalid);
  return { ...link, expiresAt: data.expiresAt, maxUses };
}

export async function acceptInvite(config: GatewayConfig, link: RoomInviteLink): Promise<{ room: Room; ownerDid: string }> {
  if (!inviteParams(link.roomId, link.token)) throw new Error(invalid);
  const data = await post(config, `invites/${link.token}/accept`, { roomId: link.roomId });
  const { id, title, createdAt } = record(data.room);
  if (id !== link.roomId || typeof title !== "string" || !title.trim() || title.length > 128 ||
    typeof createdAt !== "string" || createdAt.length !== 24 || !Number.isFinite(Date.parse(createdAt)) ||
    typeof data.ownerDid !== "string" || data.ownerDid.length > 128) throw new Error(invalid);
  try { didToPublicKey(data.ownerDid); } catch { throw new Error(invalid); }
  return { room: { id, title, createdAt }, ownerDid: data.ownerDid };
}
