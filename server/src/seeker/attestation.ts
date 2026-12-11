import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { join } from "node:path";
import { getAddressDecoder } from "@solana/kit";
import { publishOnce, readPrivateFile } from "./storage.js";

const SEED_BYTES = 32;
// RFC 8410 PKCS#8 header for an Ed25519 seed.
const ED25519_PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

export interface SeekerAttestation {
  did: string;
  issuedAt: string;
  sgtMint: string;
  wallet: string;
  sig: string;
}

/** Flat JCS object: UTF-8, sorted keys, sig excluded. */
export function attestationBytes({ did, issuedAt, sgtMint, wallet }: Omit<SeekerAttestation, "sig">): Buffer {
  return Buffer.from(JSON.stringify({ did, issuedAt, sgtMint, wallet }), "utf8");
}

function signingSeed(dataDir: string, secret?: string): Buffer {
  if (secret) {
    const seed = Buffer.from(secret, "base64url");
    if (seed.length === SEED_BYTES && (secret === seed.toString("base64") || secret === seed.toString("base64url"))) {
      return seed;
    }
    throw new Error("SERVER_SIGNING_SECRET must encode a 32-byte Ed25519 seed in base64 or base64url");
  }
  const path = join(dataDir, "seeker-signing.key");
  const existing = readPrivateFile(path, SEED_BYTES);
  if (existing) return existing;
  const seed = randomBytes(SEED_BYTES);
  if (publishOnce(path, seed)) return seed;
  // Concurrent first start: every process uses the key that won the atomic publish.
  const winner = readPrivateFile(path, SEED_BYTES);
  if (!winner) throw new Error("Missing Seeker signing seed");
  return winner;
}

export function loadSeekerSigner(dataDir: string, secret?: string) {
  const seed = signingSeed(dataDir, secret);
  if (seed.length !== SEED_BYTES) throw new Error("Invalid Seeker signing seed length");
  const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, seed]), format: "der", type: "pkcs8" });
  const rawKey = createPublicKey(privateKey).export({ format: "jwk" }).x!;
  return {
    publicKey: getAddressDecoder().decode(Buffer.from(rawKey, "base64url")),
    attest(did: string, wallet: string, sgtMint: string, issuedAt: string): SeekerAttestation {
      const fields = { did, issuedAt, sgtMint, wallet };
      return { ...fields, sig: sign(null, attestationBytes(fields), privateKey).toString("base64url") };
    },
  };
}
