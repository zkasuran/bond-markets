import type { SessionSigner } from "../bridge/session";
import { createBondReader } from "../market/client";
import { InvalidMarketResponse, marketFields as field, readMarketPriceAt } from "../market/contracts";
import { isCallNodePayload } from "../model/call";
import { callHash } from "./payload";

const MAX_ROOM_CALLS = 100;
const optionalMint = field.nullable(field.address);
const optionalPercent = field.nullable(field.decimal);

function count(value: unknown) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_ROOM_CALLS) throw new InvalidMarketResponse();
  return value;
}

const readCaller = field.object({
  rank: count, caller: field.address, wallet: field.address, did: field.text, sgtMint: optionalMint,
  calls: count, resolved: count, wins: count,
  hitRatePct: optionalPercent, averageReturnPct: optionalPercent, bestReturnPct: optionalPercent,
});

const readScore = field.object({
  entry: readMarketPriceAt, exit: field.nullable(readMarketPriceAt), sgtMint: optionalMint,
  status: field.literal("open", "awaiting_price", "resolved"), resolvesAt: field.timestamp,
  currentPriceUsd: field.nullable(field.decimal), priceAsOf: field.nullable(field.timestamp),
  returnPct: optionalPercent, stale: field.boolean,
});

function readScoredCall(value: unknown) {
  if (!isCallNodePayload(value) || !("hash" in value) || value.hash !== callHash(value.call)) throw new InvalidMarketResponse();
  const { call, signature, cluster } = value;
  const score = readScore(value);
  if ((score.status === "resolved") !== (score.exit !== null)) throw new InvalidMarketResponse();
  return { call, signature, cluster, ...score };
}

const readBoard = field.object({ room: field.text, leaderboard: field.array(readCaller, MAX_ROOM_CALLS) });
const readHistory = field.object({ room: field.text, calls: field.array(readScoredCall, MAX_ROOM_CALLS) });
export type RankedCaller = ReturnType<typeof readCaller>;
export type ScoredCall = ReturnType<typeof readScoredCall>;

/** A wallet and a Seeker mint are distinct ranking identities even if their addresses coincide. */
export function callerKey(wallet: string, sgtMint: string | null) {
  return sgtMint ? `seeker:${sgtMint}` : `wallet:${wallet}`;
}

export async function loadRoomCalls(room: string, signer: SessionSigner, signal?: AbortSignal, baseUrl?: string) {
  const reader = createBondReader({ signer, baseUrl });
  const query = `?room=${encodeURIComponent(room)}`;
  const [board, history] = await Promise.all([
    reader.get(`calls/leaderboard${query}`, readBoard, signal),
    reader.get(`calls${query}`, readHistory, signal),
  ]);
  if (board.room !== room || history.room !== room || history.calls.some((r) => r.call.room !== room)) throw new InvalidMarketResponse();

  // The server credits earlier receipts from the same wallet to its attested Seeker.
  const mintByWallet = new Map<string, string>();
  for (const row of history.calls) if (row.sgtMint) mintByWallet.set(row.call.caller, row.sgtMint);
  for (const row of board.leaderboard) if (row.sgtMint) mintByWallet.set(row.wallet, row.sgtMint);
  const groups = new Map<string, ScoredCall[]>();
  for (const row of history.calls) {
    const key = callerKey(row.call.caller, row.sgtMint ?? mintByWallet.get(row.call.caller) ?? null);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return board.leaderboard.map((caller) => {
    const key = callerKey(caller.wallet, caller.sgtMint);
    return { ...caller, key, history: groups.get(key) ?? [] };
  });
}

export type CallerHistory = Awaited<ReturnType<typeof loadRoomCalls>>[number];
