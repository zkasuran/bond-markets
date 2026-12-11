import { allowBearer, bondGatewayBaseUrl, getStreamingFetch, joinUrl } from "../bridge/net";
import { DeviceSessionHttpError, invalidateSession, requestSessionToken, type SessionSigner } from "../bridge/session";
import { MARKET_PRICE_AT_INTERVALS, MAX_UNIX_SECONDS, readMarketPriceAt, type MarketPriceAtResponse } from "../market/contracts";
import { isCallPayload, type CallAnchor } from "../model/call";
import { verifySeekerAttestation, type SeekerAttestation } from "../seeker/attestation";
import { isOffline } from "../utils/network-state";
import { OFFLINE_MESSAGE } from "../utils/offline";
import { callHash, canonicalCall } from "./payload";

const VERIFY_TIMEOUT_MS = 40_000;
const MAX_VERIFY_RESPONSE_BYTES = 8 * 1024;
const UNREACHABLE = "Could not reach Bond to verify the call. Check your connection then try checking again.";
const SESSION_UNAVAILABLE = "Could not open a Bond session. Try checking again.";
const VERIFY_BACKOFF_MS = 2_000;

export class CallPendingError extends Error {
  constructor(message: string, readonly retryAfterMs = 0) {
    super(message);
  }
}

export type CallVerification =
  | { status: "verified"; blockTime: number; entry: MarketPriceAtResponse }
  | { status: "rejected"; message: string };

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const body = response.body;
  if (!body) return null;
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      if (signal.aborted) throw new CallPendingError(UNREACHABLE);
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_VERIFY_RESPONSE_BYTES) throw new CallPendingError("Bond returned too much call data. Try checking again.");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

const rejectionMessages: Readonly<Record<string, string | undefined>> = {
  "400:bad_request": "Check the call details before signing again.",
  "404:no_candle": "No entry price was found for the block time.",
  "404:not_found": "No market was found for the token at the block time.",
  "409:signature_conflict": "This signature belongs to a different call.",
  "422:failed_transaction": "The Solana transaction failed. Check the Explorer receipt.",
  "422:wrong_signer": "The transaction was signed by a different wallet.",
  "422:wrong_memo": "The memo does not match this call.",
  "422:wrong_time": "The block time is too far from the entry quote. Refresh the quote before signing again.",
};

function readVerification(value: unknown, response: Response, anchor: CallAnchor): CallVerification {
  const data = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (!response.ok) {
    const code = typeof data.error === "string" ? `${response.status}:${data.error}` : "";
    const message = rejectionMessages[code];
    if (message) return { status: "rejected", message };
    if (code === "409:not_finalized") throw new CallPendingError("Waiting for Solana finality.", 5_000);
    if (code === "409:price_pending") throw new CallPendingError("Waiting for the entry price candle to close.", 15_000);
    if (code === "503:rpc_unavailable") throw new CallPendingError("Solana could not check the call. Try checking again.", VERIFY_BACKOFF_MS);
    if (code === "429:rate_limited") throw new CallPendingError("Market data is rate limited. Try checking again shortly.");
    if (response.status === 429) throw new CallPendingError("Verification is busy. Retry shortly.");
    throw new CallPendingError("Bond could not verify the call yet. Try checking again.");
  }

  const { call, signature, cluster, hash, blockTime } = data;
  if (isCallPayload(call) && canonicalCall(call) === canonicalCall(anchor.call) && hash === callHash(anchor.call)
    && signature === anchor.signature && cluster === anchor.cluster
    && typeof blockTime === "number" && Number.isSafeInteger(blockTime) && blockTime >= 0 && blockTime <= MAX_UNIX_SECONDS
    && Math.abs(blockTime * 1_000 - Date.parse(call.entryAt)) <= 10 * 60_000) {
    const entry = readMarketPriceAt(data.entry);
    const interval = MARKET_PRICE_AT_INTERVALS[entry.tf];
    if (Date.parse(entry.at) === (blockTime - blockTime % interval) * 1_000) return { status: "verified", blockTime, entry };
  }
  throw new CallPendingError("Bond returned a different call receipt. Try checking again.");
}

/** POST is idempotent by anchor. Do not include the room-only note or symbol. */
export async function verifyCall(
  anchor: CallAnchor,
  signer: SessionSigner | null,
  signal?: AbortSignal,
  gateway = bondGatewayBaseUrl(),
  seeker?: { publicKey: string; attestation: SeekerAttestation },
): Promise<CallVerification> {
  if (!/^https?:\/\/[^/\\@?#\s]+(?:\/[^\\@?#\s]*)?\/v1$/i.test(gateway) || !allowBearer(gateway)) {
    throw new CallPendingError("Check the Bond server address before verifying this call.");
  }
  if (signal?.aborted) throw new CallPendingError(UNREACHABLE);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const { call, signature, cluster } = anchor;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function request() {
    let refreshed = false;
    let attestation = seeker && verifySeekerAttestation(seeker.attestation, seeker.publicKey, call.did, call.caller)
      ? seeker.attestation : undefined;
    for (;;) {
      if (isOffline()) throw new CallPendingError(OFFLINE_MESSAGE);
      const token = await requestSessionToken(gateway, signer);
      if (!token || controller.signal.aborted) throw new CallPendingError(SESSION_UNAVAILABLE);
      if (isOffline()) throw new CallPendingError(OFFLINE_MESSAGE);
      const response = await getStreamingFetch()(joinUrl(gateway, "calls/verify"), {
        method: "POST",
        headers: { accept: "application/json", authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ call, signature, cluster, attestation }),
        signal: controller.signal,
      });
      if (response.status === 401) {
        void response.body?.cancel().catch(() => undefined);
        invalidateSession(token);
        if (!refreshed) { refreshed = true; continue; }
        break;
      }
      const data = await readJson(response, controller.signal);
      if (attestation && response.status === 422 && (data as { error?: unknown } | null)?.error === "invalid_attestation") {
        // A rotated issuer key can retire a badge. The independently signed call still counts.
        attestation = undefined;
        continue;
      }
      return readVerification(data, response, anchor);
    }
    throw new CallPendingError(SESSION_UNAVAILABLE);
  }

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { abort(); reject(new CallPendingError(UNREACHABLE)); }, VERIFY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request(), timeout]);
  } catch (error) {
    if (isOffline()) throw new CallPendingError(OFFLINE_MESSAGE);
    if (error instanceof CallPendingError) throw error;
    if (error instanceof DeviceSessionHttpError && error.status < 500) {
      throw new CallPendingError(error.status === 429 ? "Bond is busy. Try checking again shortly." : SESSION_UNAVAILABLE);
    }
    throw new CallPendingError(UNREACHABLE, VERIFY_BACKOFF_MS);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
