// Wallet to identity binding. Bond's device identity is an Ed25519 did:key (identity/keys.ts).
// The connected Seeker wallet is a separate Solana keypair. We tie them together once with a
// challenge the WALLET signs, proving the same person controls both. The device key keeps
// signing messages per node; the wallet is the displayed identity and the USDC payer. We do
// this once rather than per message because MWA prompts the user on every wallet signature.
//
// The wallet adapter is loaded only inside bindWalletToIdentity on Android.
import * as SecureStore from "expo-secure-store";
import { requireAuth } from "../protection/gate";
import { approveSigning } from "../protection/signing";
import { base64urlnopad } from "@scure/base";
import { keypairFromSecret, signBytes } from "../identity/keys";
import {
  BINDING_CONTEXT, BINDING_TTL_MS, bindingMessageBytes, verifyBinding,
  type BindingChallenge, type WalletBinding,
} from "./binding-proof";
import type { WalletConnection } from "./wallet";

export {
  BINDING_CONTEXT, BINDING_TTL_MS, bindingMessageBytes, buildBindingMessage, verifyBinding,
  type BindingChallenge, type WalletBinding,
} from "./binding-proof";

const BINDING_KEY_PREFIX = "bond.walletBinding.";
const BINDING_VERSION_KEY_PREFIX = "bond.walletBindingVer.";

/** What a successful bind returns: the stored binding and the live wallet session it signed
 *  with, so the caller can persist a usable token rather than only the address. */
export interface BindResult {
  binding: WalletBinding;
  connection: WalletConnection;
}

/** MWA returns the message with a 64-byte Ed25519 signature. Take the trailing 64 bytes;
 *  a payload that is exactly 64 bytes is already the bare signature. */
export function extractSignature(signedPayload: Uint8Array): Uint8Array {
  if (signedPayload.length < 64) {
    throw new Error("Signed payload is too short to contain a signature");
  }
  return signedPayload.slice(signedPayload.length - 64);
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c || typeof c.getRandomValues !== "function") {
    throw new Error("No CSPRNG available for the binding nonce");
  }
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// SecureStore keys allow only [A-Za-z0-9._-] and a did:key contains a colon, so map it.
export function bindingKey(did: string): string {
  return BINDING_KEY_PREFIX + did.replace(/[^A-Za-z0-9._-]/g, "_");
}

// The companion key holding the monotonic version floor (high-water mark) for a did.
function versionKey(did: string): string {
  return BINDING_VERSION_KEY_PREFIX + did.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** The highest binding version ever stored for this did, 0 when none is on record. A loaded
 *  or verified binding must meet this floor, so a re-planted older binding is refused on read
 *  rather than only blocked on write. */
async function readVersionFloor(did: string): Promise<number> {
  const raw = await SecureStore.getItemAsync(versionKey(did));
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Raise the stored version floor to `version` when it is higher. Monotonic: it never
 *  decreases, so no previously superseded version can be made to verify again. */
async function bumpVersionFloor(did: string, version: number): Promise<void> {
  if (!Number.isInteger(version) || version < 1) return;
  if (version > (await readVersionFloor(did))) {
    await SecureStore.setItemAsync(versionKey(did), String(version));
  }
}

/** Persist a binding. Guards a rebind: a still-valid stored binding is only replaced by one
 *  that strictly supersedes its version, and switching to a different wallet needs explicit
 *  consent (`allowRebind`). A dead or unverifiable stored binding never blocks a fresh one. */
export async function saveBinding(binding: WalletBinding, opts: { allowRebind?: boolean } = {}): Promise<void> {
  const existingRaw = await SecureStore.getItemAsync(bindingKey(binding.did));
  if (existingRaw) {
    let existing: WalletBinding | null = null;
    try {
      existing = JSON.parse(existingRaw) as WalletBinding;
    } catch {
      existing = null;
    }
    if (existing && verifyBinding(existing, 1)) {
      if (!(binding.version > existing.version)) {
        throw new Error("A current wallet binding already exists for this identity; a rebind must use a newer version");
      }
      if (existing.walletAddress !== binding.walletAddress && !opts.allowRebind) {
        throw new Error("This identity is already bound to a different wallet. Rebind in Settings.");
      }
    }
  }
  await SecureStore.setItemAsync(bindingKey(binding.did), JSON.stringify(binding));
  // Record the new version as the floor so a later re-plant of an older binding is refused.
  await bumpVersionFloor(binding.did, binding.version);
}

/** Load a binding and RE-VERIFY it before returning it. A tampered walletAddress, a broken
 *  signature, an expired window or a did mismatch returns null, so a stored value is never
 *  trusted as a payout identity without the signatures still checking out on read. */
export async function loadBinding(did: string): Promise<WalletBinding | null> {
  const raw = await SecureStore.getItemAsync(bindingKey(did));
  if (!raw) return null;
  let parsed: WalletBinding;
  try {
    parsed = JSON.parse(raw) as WalletBinding;
  } catch {
    return null;
  }
  if (parsed.did !== did) return null;
  // Reject a superseded binding on read: a genuine but older version re-planted under this
  // did must not re-verify, even though its signatures are real and it is inside the TTL.
  const floor = await readVersionFloor(did);
  if (!verifyBinding(parsed, floor, { context: BINDING_CONTEXT })) return null;
  await bumpVersionFloor(did, parsed.version);
  return parsed;
}

export async function clearBinding(did: string): Promise<void> {
  await SecureStore.deleteItemAsync(bindingKey(did));
}

export async function isWalletBound(did: string): Promise<boolean> {
  return (await loadBinding(did)) !== null;
}

/** Bind the connected wallet to the device did:key with a TWO-sided challenge: the wallet
 *  signs it through MWA and the device did:key counter-signs the same bytes. The caller must
 *  hold the device key for `did`, else the bind is refused, so a binding is always for this
 *  device's own identity. Verifies both signatures, guards a rebind, stores the binding and
 *  returns it with the live session it signed with. Android-only via the dynamic wallet
 *  import. Pass an existing connection to skip a second authorize prompt. */
export async function bindWalletToIdentity(
  did: string,
  deviceSecretKey: Uint8Array,
  connection?: WalletConnection,
  opts: { allowRebind?: boolean; onAuthorized?: (connection: WalletConnection) => Promise<void> } = {},
): Promise<BindResult> {
  if (keypairFromSecret(deviceSecretKey).did !== did) {
    throw new Error("The device key does not control the did being bound");
  }
  if (opts.allowRebind) {
    const auth = await requireAuth("unlockKey", { reason: "rebind your wallet" });
    if (!auth.ok) throw new Error(auth.outcome === "no_pin"
      ? "Set a PIN in Protection to approve a new wallet."
      : "Wallet rebind was not approved. Try again when ready.");
  } else {
    await approveSigning("bind your wallet to this device");
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const wallet: typeof import("./wallet") = require("./wallet");
  // A rebind confirms the selected replacement account again in the signing session.
  const signingConnection = opts.allowRebind && !connection ? await wallet.connectWallet() : connection;
  const prevRaw = await SecureStore.getItemAsync(bindingKey(did));
  let prevVersion = 0;
  if (prevRaw) {
    try {
      prevVersion = (JSON.parse(prevRaw) as WalletBinding).version ?? 0;
    } catch {
      prevVersion = 0;
    }
  }
  // A rebind must strictly exceed the monotonic version floor, not just the stored binding,
  // so a new binding is always above any version seen before, even after a clear.
  const floor = await readVersionFloor(did);
  const nextVersion = Math.max(prevVersion, floor) + 1;

  const now = Date.now();
  const nonce = randomNonce();
  const challengeFor = (walletAddress: string): BindingChallenge => ({
    did,
    walletAddress,
    nonce,
    context: BINDING_CONTEXT,
    version: nextVersion,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + BINDING_TTL_MS).toISOString(),
  });
  const { signedPayload, connection: signingSession } = await wallet.signMessageWithSession(async (account) => {
    await opts.onAuthorized?.(account);
    return bindingMessageBytes(challengeFor(account.address));
  }, signingConnection);
  const challenge = challengeFor(signingSession.address);
  const message = bindingMessageBytes(challenge);
  const walletSignature = extractSignature(signedPayload);
  const didSignature = signBytes(message, deviceSecretKey);

  const binding: WalletBinding = {
    ...challenge,
    walletSignature: base64urlnopad.encode(walletSignature),
    didSignature: base64urlnopad.encode(didSignature),
    boundAt: new Date().toISOString(),
  };
  if (!verifyBinding(binding, binding.version, { context: BINDING_CONTEXT })) {
    throw new Error("Wallet or device signature did not verify for this binding");
  }
  await saveBinding(binding, opts);
  return { binding, connection: signingSession };
}
