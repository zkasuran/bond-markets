// Device session for the Bond gateway. No secret ships in the app bundle: the app proves
// control of its on-device did:key by signing a fresh server challenge and gets back a
// short-lived token (see server/src/session.ts). Foreground sessions live in memory. A headless
// widget can restore its session from secure storage between Android worker runs.
import { base64urlnopad } from "@scure/base";
import { signBytes } from "../identity/keys";
import { allowBearer, getStreamingFetch, joinUrl } from "./net";

/** Refresh this long before the server's expiry so a token never lapses mid-request. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const MINT_TIMEOUT_MS = 10_000;

export interface SessionSigner {
  did: string;
  secretKey: Uint8Array;
}

export class SessionTransportError extends Error {}

/** The exact bytes the server verifies. Must match server/src/session.ts sessionMessageBytes. */
export function sessionMessage(did: string, challenge: string): Uint8Array {
  return new TextEncoder().encode(["Bond session v1", `did: ${did}`, `challenge: ${challenge}`].join("\n"));
}

export interface DeviceSession {
  baseUrl: string;
  did: string;
  token: string;
  expiresAt: number;
}

export class DeviceSessionHttpError extends Error {
  constructor(readonly status: number) {
    super(`Bond session request failed (${status})`);
  }
}

async function sessionJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new DeviceSessionHttpError(response.status);
  }
  return response.json();
}

async function mint(baseUrl: string, signer: SessionSigner): Promise<DeviceSession | undefined> {
  const f = getStreamingFetch();
  const send: typeof f = async (url, init) => {
    try {
      return await f(url, init);
    } catch {
      throw new SessionTransportError();
    }
  };
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), MINT_TIMEOUT_MS);
  try {
    const ch = await send(joinUrl(baseUrl, "session/challenge"), { method: "GET", signal });
    const challenge = ((await sessionJson(ch)) as { challenge?: unknown } | null)?.challenge;
    if (signal.aborted || typeof challenge !== "string" || !challenge || challenge.length > 256) return undefined;
    const signature = base64urlnopad.encode(signBytes(sessionMessage(signer.did, challenge), signer.secretKey));
    const res = await send(joinUrl(baseUrl, "session"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ did: signer.did, challenge, signature }),
      signal,
    });
    const body = (await sessionJson(res)) as { token?: unknown; expiresAt?: unknown } | null;
    if (signal.aborted || typeof body?.token !== "string" || !body.token || body.token.length > 512 ||
        /\s/.test(body.token) || typeof body.expiresAt !== "number" || !Number.isSafeInteger(body.expiresAt)) return undefined;
    return { baseUrl, did: signer.did, token: body.token, expiresAt: body.expiresAt };
  } finally {
    clearTimeout(timer);
  }
}

export function createDeviceSessions(
  initial: DeviceSession | null = null,
  persist?: (session: DeviceSession | null) => Promise<void>,
) {
  let cached = initial;
  const inflight = new Map<string, Promise<string | undefined>>();

  /** A delayed 401 can reject an old token after another caller has refreshed it. */
  function invalidateSession(rejectedToken?: string) {
    if (rejectedToken === undefined || cached?.token === rejectedToken) {
      cached = null;
      return persist?.(null);
    }
  }

  /** Share one mint per gateway and signer while preserving transport failures for market reads. */
  async function requestSessionToken(baseUrl: string, signer: SessionSigner | null, now = Date.now()) {
    if (!signer || !allowBearer(baseUrl)) return undefined;
    if (cached?.baseUrl === baseUrl && cached.did === signer.did && cached.expiresAt - REFRESH_MARGIN_MS > now) {
      return cached.token;
    }
    const key = JSON.stringify([baseUrl, signer.did]);
    const pending = inflight.get(key);
    if (pending) return pending;
    const next = mint(baseUrl, signer)
      .then(async (session) => {
        if (session) {
          cached = session;
          await persist?.(session);
        }
        return session?.token;
      })
      .finally(() => { inflight.delete(key); });
    inflight.set(key, next);
    return next;
  }

  // Background callers can skip work on failure. Interactive reads also need the reason.
  function sessionToken(baseUrl: string, signer: SessionSigner | null, now?: number) {
    return requestSessionToken(baseUrl, signer, now).catch(() => undefined);
  }

  return { sessionToken, requestSessionToken, invalidateSession };
}

export const deviceSessions = createDeviceSessions();
export const { sessionToken, requestSessionToken, invalidateSession } = deviceSessions;
