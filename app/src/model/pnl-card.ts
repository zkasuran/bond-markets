import type { VerifyResult } from "../identity/sign";
import { readWalletPnlSnapshot, type MarketWalletPnlResponse } from "../market/contracts";
import { BINDING_CONTEXT, verifyBinding, type WalletBinding } from "../solana/binding-proof";
import type { BondNode } from "./node";

/** The signed snapshot and the proof that lets another device check wallet ownership offline. */
export interface PnlCardPayload {
  snapshot: MarketWalletPnlResponse;
  binding: WalletBinding;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isoTime(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 24) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function signature(value: unknown): boolean {
  return typeof value === "string" && value.length === 86 && !/[^A-Za-z0-9_-]/.test(value);
}

function isBinding(value: unknown, address: string): value is WalletBinding {
  return record(value) && value.walletAddress === address && value.context === BINDING_CONTEXT &&
    typeof value.did === "string" && value.did.length <= 64 && value.did.startsWith("did:key:z") &&
    typeof value.nonce === "string" && value.nonce.length > 0 && value.nonce.length <= 128 &&
    !/[^A-Za-z0-9_-]/.test(value.nonce) &&
    typeof value.version === "number" && Number.isSafeInteger(value.version) && value.version > 0 &&
    isoTime(value.issuedAt) && isoTime(value.expiresAt) && isoTime(value.boundAt) &&
    signature(value.walletSignature) && signature(value.didSignature);
}

export function isPnlCardPayload(value: unknown): value is PnlCardPayload {
  if (!record(value)) return false;
  try {
    const snapshot = readWalletPnlSnapshot(value.snapshot);
    return !snapshot.stale && isBinding(value.binding, snapshot.address);
  } catch {
    return false;
  }
}

/** Historical cards keep the binding valid at posting. A viewer never needs the sender's wallet session. */
export function isVerifiedPnlCard(
  node: BondNode,
  signatureStatus: VerifyResult,
): node is BondNode<PnlCardPayload> & { type: "pnl_card" } {
  if (signatureStatus !== "verified" || node.sig?.canon !== "jcs-v1" || node.sig.alg !== "ed25519" ||
      node.type !== "pnl_card" || node.author?.kind !== "human" ||
      !isPnlCardPayload(node.payload) || !isoTime(node.createdAt)) return false;
  const { binding } = node.payload;
  return binding.did === node.author.did && node.createdAt >= binding.issuedAt &&
    verifyBinding(binding, 1, { context: BINDING_CONTEXT, now: Date.parse(node.createdAt) });
}
