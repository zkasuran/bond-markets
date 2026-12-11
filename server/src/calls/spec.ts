import { createHash } from "node:crypto";
import { isSignature } from "@solana/kit";
import { z } from "zod";
import { didKeyToPublicKey } from "../agent/skills.js";
import { decimal, isSolanaMint } from "../market/shape.js";

export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const roomId = z.string().min(1).max(256).refine((s) => s === s.trim() && !/\p{Cc}/u.test(s));
export const signatureSchema = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/).pipe(z.string().refine(isSignature));
export const clusterSchema = z.enum(["devnet", "mainnet-beta", "mainnet"]).transform((cluster) =>
  cluster === "mainnet" ? "mainnet-beta" : cluster);
export type CallCluster = z.infer<typeof clusterSchema>;

function isDeviceDid(value: string): boolean {
  if (value.length > 128) return false;
  try {
    didKeyToPublicKey(value);
    return true;
  } catch {
    return false;
  }
}

export const callSchema = z.object({
  v: z.literal("1"),
  kind: z.literal("bond.call"),
  room: roomId,
  caller: z.string().refine(isSolanaMint),
  did: z.string().refine(isDeviceDid),
  network: z.literal("solana"),
  token: z.string().refine(isSolanaMint),
  direction: z.enum(["up", "down"]),
  horizon: z.enum(["24h", "7d"]),
  entryPriceUsd: z.string().refine((s) => decimal(s) !== null),
  entryAt: z.string().datetime({ precision: 3 }).refine((s) => {
    const ms = Date.parse(s);
    return Number.isFinite(ms) && new Date(ms).toISOString() === s;
  }),
  nonce: z.string().length(16).regex(/^[0-9a-f]+$/i),
}).strict();

export type CallPayload = z.infer<typeof callSchema>;

/** Every value is a string. Keep its exact bytes, including the price's trailing zeroes. */
export function canonicalCall(call: CallPayload): string {
  return JSON.stringify(call, Object.keys(call).sort());
}

export function callHash(call: CallPayload): string {
  return createHash("sha256").update(canonicalCall(call), "utf8").digest("hex");
}

export function callMemo(call: CallPayload): string {
  return `bond:call:v1:${callHash(call)}`;
}
