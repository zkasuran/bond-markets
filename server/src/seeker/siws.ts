import { randomBytes } from "node:crypto";
import { getAddressDecoder } from "@solana/kit";
import { createSignInMessage, parseSignInMessage, verifySignIn } from "@solana/wallet-standard-util";
import { z } from "zod";
import { SeekerError } from "./errors.js";

const TTL_MS = 10 * 60_000;
const MAX_PENDING = 4096;
const MAX_MESSAGE_BYTES = 1024;
const STATEMENT = "Verify Seeker ownership for Bond Markets";

export interface SeekerChallenge {
  domain: string;
  statement: string;
  uri: string;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

export class SeekerChallenges {
  private readonly pending = new Map<string, { did: string; expires: number; payload: SeekerChallenge }>();
  private readonly origin: URL;

  constructor(domain: string, private readonly now: () => number = Date.now) {
    if (!domain || domain.length > 255 || /[\s/@?#\\%]/.test(domain)) {
      throw new Error("IDENTITY_DOMAIN must be a host with an optional port");
    }
    this.origin = new URL(`https://${domain}`);
  }

  issue(did: string): SeekerChallenge {
    const now = this.now();
    // Lazy expiry keeps the reason available to late callers. At capacity, discard expired
    // challenges before admitting another one. A live challenge is never evicted.
    if (this.pending.size >= MAX_PENDING) {
      for (const [nonce, entry] of this.pending) {
        if (entry.expires > now) break;
        this.pending.delete(nonce);
      }
      if (this.pending.size >= MAX_PENDING) {
        throw new SeekerError(429, "nonce_capacity", "Too many pending sign-ins. Try again later.");
      }
    }
    const expires = now + TTL_MS;
    const payload = {
      domain: this.origin.host,
      statement: STATEMENT,
      uri: this.origin.origin,
      nonce: randomBytes(16).toString("hex"),
      issuedAt: new Date(now).toISOString(),
      expirationTime: new Date(expires).toISOString(),
    };
    this.pending.set(payload.nonce, { did, expires, payload });
    return payload;
  }

  consume(nonce: string, did: string): SeekerChallenge {
    const entry = this.pending.get(nonce);
    if (!entry || entry.did !== did) {
      throw new SeekerError(401, "invalid_nonce", "Request a new sign-in for this device.");
    }
    // No await between lookup and deletion: two requests cannot use the same challenge.
    this.pending.delete(nonce);
    if (this.now() >= entry.expires) {
      throw new SeekerError(401, "expired_nonce", "Sign-in expired. Request a new sign-in.");
    }
    return entry.payload;
  }
}

const signInResult = z.object({
  address: z.string().min(1).max(44),
  signed_message: z.string().min(1).max(4 * Math.ceil(MAX_MESSAGE_BYTES / 3)),
  signature: z.string().min(1).max(88),
  signature_type: z.literal("ed25519").optional(),
});

export const verifyRequest = z.object({
  did: z.string().min(1).max(128),
  nonce: z.string().regex(/^[0-9a-f]{32}$/),
  signInResult,
});

function decodeBase64(value: string): Buffer {
  const bytes = Buffer.from(value, "base64");
  const canonical = bytes.toString("base64");
  if (value !== canonical && value !== canonical.replace(/=+$/, "")) {
    throw new SeekerError(400, "invalid_sign_in_result", "Wallet proof must use base64.");
  }
  return bytes;
}

export function verifiedWallet(payload: SeekerChallenge, result: z.infer<typeof signInResult>): string {
  const publicKey = decodeBase64(result.address);
  const signature = decodeBase64(result.signature);
  const signedMessage = decodeBase64(result.signed_message);
  if (publicKey.length !== 32 || signature.length !== 64 || signedMessage.length > MAX_MESSAGE_BYTES) {
    throw new SeekerError(400, "invalid_sign_in_result", "Invalid wallet proof size.");
  }
  const address = getAddressDecoder().decode(publicKey);
  const expected = { ...payload, address };
  if (!signedMessage.equals(createSignInMessage(expected))) {
    const parsed = parseSignInMessage(signedMessage);
    if (parsed && parsed.domain !== payload.domain) {
      throw new SeekerError(401, "wrong_domain", "The wallet signed in to a different domain.");
    }
    throw new SeekerError(401, "bad_signature", "The signed message differs from the issued challenge.");
  }
  const account = { address, publicKey, chains: ["solana:mainnet"] as const, features: [] };
  if (!verifySignIn(expected, { account, signedMessage, signature })) {
    throw new SeekerError(401, "bad_signature", "The wallet signature is invalid.");
  }
  return address;
}
