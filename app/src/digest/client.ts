import { allowBearer, bondGatewayBaseUrl, getStreamingFetch, joinUrl } from "../bridge/net";
import { deviceSessions, type SessionSigner } from "../bridge/session";
import type { BondNode } from "../model/node";
import type { Room } from "../state/store";

const TIMEOUT_MS = 20_000;
const offline = "Could not reach Bond. Check your connection and try again.";

export type DigestPreference = { enabled: true; timeZone: string } | { enabled: false; timeZone: null };
type DigestUpdate = { enabled: false } | { enabled: true; title: string; createdAt: string; timeZone: string; watch: BondNode[] };

function preference(value: unknown): DigestPreference {
  const input = value as Partial<DigestPreference> | null;
  if (input?.enabled === true && typeof input.timeZone === "string" && input.timeZone.length > 0 && input.timeZone.length <= 64) {
    return { enabled: true, timeZone: input.timeZone };
  }
  if (input?.enabled === false && input.timeZone === null) return { enabled: false, timeZone: null };
  throw new Error("Bond returned an unreadable digest setting. Try again.");
}

export function createRoomDigestClient(signer: SessionSigner, baseUrl = bondGatewayBaseUrl()) {
  async function request(roomId: string, update?: DigestUpdate, signal?: AbortSignal): Promise<DigestPreference> {
    if (!allowBearer(baseUrl)) throw new Error("Use a secure Bond gateway for the daily digest.");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, TIMEOUT_MS);
    try {
      for (const refresh of [false, true]) {
        const token = await deviceSessions.sessionToken(baseUrl, signer);
        if (!token || controller.signal.aborted) break;
        const headers: Record<string, string> = { authorization: `Bearer ${token}` };
        if (update) headers["content-type"] = "application/json";
        const response = await getStreamingFetch()(joinUrl(baseUrl, `rooms/${encodeURIComponent(roomId)}/digest`), {
          method: update ? "PUT" : "GET", headers, body: update && JSON.stringify(update), signal: controller.signal,
        }).catch(() => { throw new Error(offline); });
        if (response.ok) return preference(await response.json());
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 401 && !refresh) {
          await deviceSessions.invalidateSession(token);
          continue;
        }
        if (response.status === 403) throw new Error("Only the room owner can manage the daily digest.");
        if (response.status === 409) throw new Error("Digest capacity reached. Turn off another digest and try again.");
        if (response.status === 429) throw new Error("Too many requests. Wait a moment and try again.");
        break;
      }
      throw new Error(offline);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  return {
    baseUrl,
    get: (roomId: string, signal?: AbortSignal) => request(roomId, undefined, signal),
    set: (room: Room, enabled: boolean, watch: BondNode[]) => request(room.id, enabled ? {
      enabled, title: room.title.slice(0, 128), createdAt: room.createdAt,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", watch,
    } : { enabled }),
  };
}
