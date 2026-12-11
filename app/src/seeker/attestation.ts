import { base64urlnopad } from "@scure/base";
import { didToPublicKey, solanaAddressToPublicKey, verifyBytes } from "../identity/keys";
import { isSolanaAddress } from "../market/reference";
import type { Identity } from "../model/node";

export interface SeekerAttestation {
  did: string;
  issuedAt: string;
  sgtMint: string;
  wallet: string;
  sig: string;
}

export function isUtcMillis(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 24) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

/** The issuer key comes from Bond's key route. A peer only supplies the signed proof. */
export function verifySeekerAttestation(
  value: unknown, publicKey: string, expectedDid: string, expectedWallet?: string,
): value is SeekerAttestation {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 5) return false;
  const { did, issuedAt, sgtMint, wallet, sig } = value as Partial<SeekerAttestation>;
  if (typeof did !== "string" || did !== expectedDid || did.length > 128 || !isUtcMillis(issuedAt) ||
      !isSolanaAddress(sgtMint) || !isSolanaAddress(wallet) || !isSolanaAddress(publicKey) ||
      (expectedWallet !== undefined && wallet !== expectedWallet) || typeof sig !== "string" || sig.length !== 86) return false;
  try {
    didToPublicKey(did);
    const signature = base64urlnopad.decode(sig);
    const bytes = new TextEncoder().encode(JSON.stringify({ did, issuedAt, sgtMint, wallet }));
    return verifyBytes(signature, bytes, solanaAddressToPublicKey(publicKey));
  } catch {
    return false;
  }
}

/** A verified profile also identifies earlier signed messages by that member in this room. */
export function attestedRoomMembers(profiles: readonly Identity[], publicKey: string | null): Set<string> {
  const members = new Set<string>();
  if (!publicKey) return members;
  for (const member of profiles) {
    if (member?.kind === "human" && member.seekerAttestation && !members.has(member.did) &&
        verifySeekerAttestation(member.seekerAttestation, publicKey, member.did)) members.add(member.did);
  }
  return members;
}
