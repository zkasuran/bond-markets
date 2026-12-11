// A binding travels with a receipt. Verifying it needs only public keys and signed bytes.
import { base64urlnopad } from "@scure/base";
import { didToPublicKey, solanaAddressToPublicKey, verifyBytes } from "../identity/keys";

const utf8 = new TextEncoder();

/** Domain tag mixed into every binding message. Bump the suffix on message-format changes. */
export const BINDING_CONTEXT = "bond:wallet-did-binding:v1";

/** A stored binding is valid for one year. */
export const BINDING_TTL_MS = 365 * 24 * 60 * 60 * 1000;

const CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface BindingChallenge {
  /** The device did:key being bound. */
  did: string;
  /** Base58 Solana address of the wallet being bound. */
  walletAddress: string;
  /** Random per-binding value, fresh for every challenge. */
  nonce: string;
  /** Domain/context tag, always BINDING_CONTEXT for a Bond binding. */
  context: string;
  /** Monotonic epoch per did. A rebind must strictly supersede the stored version. */
  version: number;
  /** ISO 8601 timestamp the challenge was issued. */
  issuedAt: string;
  /** ISO 8601 timestamp after which the binding no longer verifies. */
  expiresAt: string;
}

export interface WalletBinding extends BindingChallenge {
  /** Base64url Ed25519 signature by the wallet over the challenge message. */
  walletSignature: string;
  /** Base64url Ed25519 signature by the device did:key over the same message. */
  didSignature: string;
  boundAt: string;
}

/** The exact human-readable text both parties sign. The wallet shows it at signing time. */
export function buildBindingMessage(challenge: BindingChallenge): string {
  return [
    "Bond wallet binding v1",
    `context: ${challenge.context}`,
    `did: ${challenge.did}`,
    `wallet: ${challenge.walletAddress}`,
    `nonce: ${challenge.nonce}`,
    `version: ${challenge.version}`,
    `issued: ${challenge.issuedAt}`,
    `expires: ${challenge.expiresAt}`,
  ].join("\n");
}

export function bindingMessageBytes(challenge: BindingChallenge): Uint8Array {
  return utf8.encode(buildBindingMessage(challenge));
}

/** Check both signatures within the validity window and at or above the caller's version floor. */
export function verifyBinding(
  binding: WalletBinding,
  expectedVersion: number,
  opts: { now?: number; context?: string } = {},
): boolean {
  try {
    if (!binding || typeof binding !== "object") return false;
    if (typeof binding.version !== "number" || binding.version < 1) return false;
    if (!Number.isFinite(expectedVersion) || binding.version < expectedVersion) return false;
    if (opts.context && binding.context !== opts.context) return false;

    const now = opts.now ?? Date.now();
    const expiresAt = Date.parse(binding.expiresAt);
    const issuedAt = Date.parse(binding.issuedAt);
    if (!Number.isFinite(expiresAt) || now > expiresAt) return false;
    if (!Number.isFinite(issuedAt) || issuedAt - now > CLOCK_SKEW_MS) return false;

    const message = bindingMessageBytes(binding);
    const walletKey = solanaAddressToPublicKey(binding.walletAddress);
    const didKey = didToPublicKey(binding.did);
    const walletSig = base64urlnopad.decode(binding.walletSignature);
    const didSig = base64urlnopad.decode(binding.didSignature);
    // An ownership proof requires normal wallet and device signing keys in the prime-order subgroup.
    const ownership = { requirePrimeOrder: true };
    return verifyBytes(walletSig, message, walletKey, ownership) && verifyBytes(didSig, message, didKey, ownership);
  } catch {
    return false;
  }
}
