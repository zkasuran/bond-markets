import type { SignInResult } from "@solana-mobile/mobile-wallet-adapter-protocol";
import { base64 } from "@scure/base";
import { allowBearer, bondGatewayBaseUrl, getStreamingFetch, joinUrl } from "../bridge/net";
import { invalidateSession, sessionToken, type SessionSigner } from "../bridge/session";
import { streamBytes } from "../bridge/sse";
import { solanaAddressToPublicKey } from "../identity/keys";
import { isSolanaAddress } from "../market/reference";
import { isUtcMillis, verifySeekerAttestation, type SeekerAttestation } from "./attestation";

const MAX_BYTES = 4096;
const MAX_LEADERBOARD_BYTES = 128 * 1024;
const MAX_ROOM_CALLS = 100;
const TIMEOUT_MS = 30_000;
const INVALID = "Bond returned an invalid Seeker proof. Request a new sign-in.";
export class SeekerOfflineError extends Error {
  constructor() { super("Could not reach Bond. Check your connection and try again."); }
}
const ERRORS: Record<string, string> = {
  no_sgt: "This wallet has no Seeker Genesis Token. Check the wallet you connected.",
  sgt_claimed: "This Seeker Genesis Token was claimed by another wallet. Connect the original wallet.",
  invalid_nonce: "Request a new sign-in for this device.",
  expired_nonce: "Sign-in expired. Request a new sign-in.",
  bad_signature: "The wallet signature did not match. Request a new sign-in.",
  wrong_domain: "The sign-in domain did not match. Request a new sign-in.",
  rpc_unavailable: "The mainnet ownership check is unavailable. Try again shortly.",
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(INVALID);
  return value as Record<string, unknown>;
}

function readChallenge(value: unknown) {
  const { nonce, domain, uri, statement, issuedAt, expirationTime } = record(value);
  if (typeof nonce !== "string" || nonce.length !== 32 || !/^[0-9a-f]+$/.test(nonce) ||
      typeof domain !== "string" || !domain || domain.length > 255 || /[\s/@?#\\%]/.test(domain) ||
      uri !== `https://${domain}` || statement !== "Verify Seeker ownership for Bond Markets" ||
      !isUtcMillis(issuedAt) || !isUtcMillis(expirationTime) || issuedAt >= expirationTime) throw new Error(INVALID);
  // Only send the fields of the challenge the server will verify to the wallet.
  return { nonce, domain, uri: `https://${domain}`, statement, issuedAt, expirationTime };
}

async function readJson(response: Response, signal: AbortSignal, maxBytes: number): Promise<unknown> {
  if (!response.body) throw new Error(INVALID);
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for await (const chunk of streamBytes(response.body, { signal })) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error(INVALID);
    text += decoder.decode(chunk, { stream: true });
  }
  if (signal.aborted) throw new SeekerOfflineError();
  try { return JSON.parse(text + decoder.decode()); } catch { throw new Error(INVALID); }
}

export function createSeekerClient(signer: SessionSigner, baseUrl = bondGatewayBaseUrl()) {
  async function request(path: string, body?: object, maxBytes = MAX_BYTES): Promise<unknown> {
    if (!/^https?:\/\/[^/\\@?#\s]+(?:\/[^\\@?#\s]*)?\/v1$/i.test(baseUrl) || !allowBearer(baseUrl)) {
      throw new Error("Set a secure Bond server address and try again.");
    }
    const token = await sessionToken(baseUrl, signer);
    if (!token) throw new SeekerOfflineError();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await getStreamingFetch()(joinUrl(baseUrl, path), {
        method: body ? "POST" : "GET", signal: controller.signal,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }).catch(() => { throw new SeekerOfflineError(); });
      if (response.status === 401) invalidateSession(token);
      const data = await readJson(response, controller.signal, maxBytes);
      if (response.ok) return data;
      // Verification consumes the nonce. A retry must start with a fresh challenge.
      const { code } = record(data);
      throw new Error(typeof code === "string" && Object.hasOwn(ERRORS, code) ? ERRORS[code] :
        response.status === 429 ? "Too many requests. Wait a moment and try again." : "Seeker verification failed. Request a new sign-in.");
    } finally { clearTimeout(timer); }
  }

  async function publicKey() {
    const data = record(await request("seeker/key"));
    if (!isSolanaAddress(data.publicKey)) throw new Error(INVALID);
    return data.publicKey;
  }

  async function verify(wallet: string, signIn: (payload: ReturnType<typeof readChallenge>) => Promise<SignInResult>) {
    const expectedAddress = base64.encode(solanaAddressToPublicKey(wallet));
    const payload = readChallenge(await request("seeker/siws"));
    const result = await signIn(payload);
    if (result.address !== expectedAddress && result.address !== expectedAddress.replace(/=+$/, "")) {
      throw new Error("The wallet changed during sign-in. Choose your bound wallet and try again.");
    }
    const { address, signed_message, signature, signature_type } = result;
    if (!signed_message || signed_message.length > 1368 || !signature || signature.length > 88 ||
        (signature_type !== undefined && signature_type !== "ed25519")) throw new Error(INVALID);
    const attestation = await request("seeker/verify", {
      nonce: payload.nonce, did: signer.did, signInResult: { address, signed_message, signature, signature_type },
    });
    const key = await publicKey();
    if (!verifySeekerAttestation(attestation, key, signer.did, wallet)) throw new Error(INVALID);
    return { publicKey: key, attestation };
  }

  async function standing(room: string, proof: SeekerAttestation): Promise<{ rank: number; calls: number } | null> {
    const data = record(await request(`calls/leaderboard?room=${encodeURIComponent(room)}`, undefined, MAX_LEADERBOARD_BYTES));
    if (data.room !== room || !Array.isArray(data.leaderboard) || data.leaderboard.length > MAX_ROOM_CALLS) {
      throw new Error("Could not read this room's leaderboard. Try again.");
    }
    for (const row of data.leaderboard) {
      if (row?.sgtMint === proof.sgtMint && row.caller === proof.sgtMint && row.wallet === proof.wallet && row.did === proof.did &&
          Number.isSafeInteger(row.rank) && row.rank > 0 && row.rank <= data.leaderboard.length &&
          Number.isSafeInteger(row.calls) && row.calls > 0 && row.calls <= MAX_ROOM_CALLS) {
        return { rank: row.rank, calls: row.calls };
      }
    }
    return null;
  }

  return { publicKey, verify, standing };
}
