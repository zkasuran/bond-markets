import { z } from "zod";
import { didKeyToPublicKey, verifyEd25519 } from "../agent/skills.js";
import { MAX_NODES_PER_ROOM } from "../limits.js";
import { isSolanaMint } from "../market/shape.js";
import { ROOM_ID } from "../rooms/invites.js";
import { roomNodeDigest } from "../rooms/signed-node.js";

export const MAX_WATCH_EDITS = 64;

const address = z.string().max(44).refine(isSolanaMint);
const watchNode = z.object({
  id: z.string().regex(ROOM_ID),
  roomId: z.string().regex(ROOM_ID),
  parentId: z.null(),
  lamport: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - MAX_NODES_PER_ROOM),
  createdAt: z.string().datetime({ precision: 3 }),
  type: z.literal("watch"),
  author: z.object({ kind: z.literal("human"), did: z.string().max(128), displayName: z.string().max(256) }),
  payload: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), address,
      symbol: z.string().min(1).max(32).refine((s) => s.trim() === s && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s)).optional(),
    }).strict(),
    z.object({ action: z.literal("remove"), address }).strict(),
  ]),
  sig: z.object({ alg: z.literal("ed25519"), canon: z.literal("jcs-v1"), signer: z.string().max(128), sig: z.string().regex(/^[\w-]{86}$/) }),
}).strict();

export interface WatchEdit {
  address: string;
  symbol: string | null;
  removed: boolean;
  lamport: number;
  did: string;
  id: string;
}

export function readWatchEdits(room: string, edits: unknown[], isMember: (did: string) => boolean): WatchEdit[] {
  const verified: WatchEdit[] = [];
  for (const input of edits.slice(0, MAX_WATCH_EDITS)) {
    const result = watchNode.safeParse(input);
    if (!result.success) continue;
    const node = result.data;
    const { did } = node.author;
    if (node.roomId !== room || node.sig.signer !== did || !isMember(did)) continue;
    try {
      const digest = roomNodeDigest(node, node.author);
      if (!verifyEd25519(digest, Buffer.from(node.sig.sig, "base64url"), didKeyToPublicKey(did))) continue;
    } catch {
      continue;
    }
    const { payload, id, lamport } = node;
    verified.push({ id, did, lamport, address: payload.address, removed: payload.action === "remove",
      symbol: payload.action === "add" ? payload.symbol ?? null : null });
  }
  return verified;
}
