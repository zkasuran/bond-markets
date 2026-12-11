import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { isCallPayload, type CallPayload } from "../model/call";

type CallFields = Omit<CallPayload, "v" | "kind" | "network">;

export function buildCallPayload(fields: CallFields): CallPayload {
  const { room, caller, did, token, direction, horizon, entryPriceUsd, entryAt, nonce } = fields;
  const call: CallPayload = { v: "1", kind: "bond.call", network: "solana", room, caller, did, token, direction, horizon, entryPriceUsd, entryAt, nonce };
  if (!isCallPayload(call)) throw new Error("Check the call details and try again.");
  return call;
}

/** Same bytes as server/src/calls/spec.ts. Keep decimal strings and Unicode verbatim. */
export function canonicalCall(call: CallPayload): string {
  return JSON.stringify(call, Object.keys(call).sort());
}

export function callHash(call: CallPayload): string {
  return bytesToHex(sha256(utf8ToBytes(canonicalCall(call))));
}

export function callMemo(call: CallPayload): string {
  return `bond:call:v1:${callHash(call)}`;
}
