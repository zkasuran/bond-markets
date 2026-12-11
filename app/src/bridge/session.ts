// Device session for the Bond gateway. No secret ships in the app bundle: the app proves
// control of its on-device did:key by signing a fresh server challenge and gets back a
// short-lived token (see server/src/session.ts). The token is cached in memory only, refreshed
// shortly before it expires and dropped on a 401 so the next call re-authenticates.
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

/** The exact bytes the server verifies. Must match server/src/session.ts sessionMessageBytes. */
export function sessionMessage(did: string, challenge: string): Uint8Array {
  return new TextEncoder().encode(["Bond session v1", `did: ${did}`, `challenge: ${challenge}`].join("\n"));
}

interface Cached {
  baseUrl: string;
  did: string;
  token: string;
  expiresAt: number;
}

let cached: Cached | null = null;
const inflight = new Map<string, Promise<string | undefined>>();

/** A delayed 401 can reject an old token after another caller has refreshed it. */
export function invalidateSession(rejectedToken?: string): void {
  if (rejectedToken === undefined || cached?.token === rejectedToken) cached = null;
}

async function mint(baseUrl: string, signer: SessionSigner): Promise<string | undefined> {
  const f = getStreamingFetch();
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), MINT_TIMEOUT_MS);
  try {
    const ch = await f(joinUrl(baseUrl, "session/challenge"), { method: "GET", signal });
    if (!ch.ok) return undefined;
    const { challenge } = (await ch.json()) as { challenge?: unknown };
    if (signal.aborted || typeof challenge !== "string" || !challenge || challenge.length > 256) return undefined;
    const signature = base64urlnopad.encode(signBytes(sessionMessage(signer.did, challenge), signer.secretKey));
    const res = await f(joinUrl(baseUrl, "session"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ did: signer.did, challenge, signature }),
      signal,
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { token?: unknown; expiresAt?: unknown };
    if (signal.aborted || typeof body.token !== "string" || !body.token || body.token.length > 512 ||
        /\s/.test(body.token) || typeof body.expiresAt !== "number" || !Number.isSafeInteger(body.expiresAt)) return undefined;
    cached = { baseUrl, did: signer.did, token: body.token, expiresAt: body.expiresAt };
    return body.token;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A valid session token for this gateway and identity, minting one when needed. Undefined
 * when there is no identity yet or the gateway is unreachable, so the caller sends no
 * credential and the server answers 401, which fails closed.
 */
export async function sessionToken(
  baseUrl: string,
  signer: SessionSigner | null,
  now: number = Date.now(),
): Promise<string | undefined> {
  if (!signer || !allowBearer(baseUrl)) return undefined;
  if (
    cached &&
    cached.baseUrl === baseUrl &&
    cached.did === signer.did &&
    cached.expiresAt - REFRESH_MARGIN_MS > now
  ) {
    return cached.token;
  }
  // Only callers for the same gateway and device can share a session mint.
  const key = JSON.stringify([baseUrl, signer.did]);
  const pending = inflight.get(key);
  if (pending) return pending;
  const next = mint(baseUrl, signer)
    .catch(() => undefined)
    .finally(() => { inflight.delete(key); });
  inflight.set(key, next);
  return next;
}
