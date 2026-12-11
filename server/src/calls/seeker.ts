import { z } from "zod";
import { base58Decode, verifyEd25519 } from "../agent/skills.js";
import { isSolanaMint } from "../market/shape.js";
import { attestationBytes, loadSeekerSigner } from "../seeker/attestation.js";
import { CallError } from "./errors.js";
import type { CallPayload } from "./spec.js";

const attestation = z.object({
  did: z.string().max(128), wallet: z.string().refine(isSolanaMint), sgtMint: z.string().refine(isSolanaMint),
  issuedAt: z.string().datetime({ precision: 3 }), sig: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
}).strict();

export function seekerVerifier(dataDir: string) {
  let publicKey: Uint8Array | undefined;
  return (input: unknown, call: CallPayload): string => {
    const result = attestation.safeParse(input);
    if (!result.success || result.data.did !== call.did || result.data.wallet !== call.caller) throw new CallError("invalid_attestation");
    publicKey ??= base58Decode(loadSeekerSigner(dataDir, process.env.SERVER_SIGNING_SECRET).publicKey);
    const sig = Buffer.from(result.data.sig, "base64url");
    if (sig.toString("base64url") !== result.data.sig || !verifyEd25519(attestationBytes(result.data), sig, publicKey)) {
      throw new CallError("invalid_attestation");
    }
    return result.data.sgtMint;
  };
}
