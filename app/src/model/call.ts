import { base58 } from "@scure/base";
import { didToPublicKey } from "../identity/keys";
import { isSolanaAddress } from "../market/reference";

export type CallDirection = "up" | "down";
export type CallHorizon = "24h" | "7d";
export type CallCluster = "devnet" | "mainnet-beta";

export const DEFAULT_CALL_CLUSTER: CallCluster = "devnet";
export const MAX_CALL_NOTE_LENGTH = 280;

/** The exact flat, all-string object committed to by the Solana memo. */
export interface CallPayload {
  v: "1";
  kind: "bond.call";
  room: string;
  caller: string;
  did: string;
  network: "solana";
  token: string;
  direction: CallDirection;
  horizon: CallHorizon;
  entryPriceUsd: string;
  entryAt: string;
  nonce: string;
}

export interface CallAnchor {
  call: CallPayload;
  signature: string;
  cluster: CallCluster;
}

/** Display fields are signed by the device as part of the room node. */
export interface CallNodePayload extends CallAnchor {
  symbol?: string;
  note?: string;
}

export function isCallCluster(value: unknown): value is CallCluster {
  return value === "devnet" || value === "mainnet-beta";
}

export function callClusterLabel(cluster: CallCluster): string {
  return cluster === "mainnet-beta" ? "Mainnet" : "Devnet";
}

export function isCallSignature(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value) || value !== value.trim()) return false;
  return base58.decode(value).length === 64;
}

export function isCallPrice(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && /^\d+(?:\.\d+)?$/.test(value) && value === value.trim();
}

function isDeviceDid(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 128) return false;
  try {
    didToPublicKey(value);
    return true;
  } catch {
    return false;
  }
}

export function isCallPayload(value: unknown): value is CallPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Partial<CallPayload>;
  return Object.keys(p).length === 12 && p.v === "1" && p.kind === "bond.call" && p.network === "solana"
    && typeof p.room === "string" && p.room.length > 0 && p.room.length <= 256 && p.room === p.room.trim() && !/\p{Cc}/u.test(p.room)
    && isSolanaAddress(p.caller) && isDeviceDid(p.did) && isSolanaAddress(p.token)
    && (p.direction === "up" || p.direction === "down") && (p.horizon === "24h" || p.horizon === "7d")
    && isCallPrice(p.entryPriceUsd)
    && typeof p.entryAt === "string" && p.entryAt.length === 24 && Number.isFinite(Date.parse(p.entryAt))
    && new Date(p.entryAt).toISOString() === p.entryAt
    && typeof p.nonce === "string" && p.nonce.length === 16 && /^[0-9a-f]+$/i.test(p.nonce);
}

export function isCallSymbol(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && value.trim().length > 0 && !/\p{Cc}/u.test(value);
}

export function isCallNodePayload(value: unknown): value is CallNodePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { call, signature, cluster, symbol, note } = value as Partial<CallNodePayload>;
  return isCallPayload(call) && isCallSignature(signature) && isCallCluster(cluster)
    && (symbol === undefined || isCallSymbol(symbol))
    && (note === undefined || (typeof note === "string" && note.length <= MAX_CALL_NOTE_LENGTH));
}
