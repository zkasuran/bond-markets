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
type RankedCaller = ReturnType<typeof readCaller>;
export type ScoredCall = ReturnType<typeof readScoredCall>;
export type CallerHistory = RankedCaller & { key: string; history: ScoredCall[] };

/** A wallet and a Seeker mint are distinct ranking identities even if their addresses coincide. */
function callerKey(wallet: string, sgtMint: string | null) {
  return sgtMint ? `seeker:${sgtMint}` : `wallet:${wallet}`;
}

function joinHistory(board: RankedCaller[], calls: ScoredCall[]): CallerHistory[] | null {
  const callers: CallerHistory[] = board.map((row) => ({ ...row, key: callerKey(row.wallet, row.sgtMint), history: [] }));
  const groups = new Map(callers.map((row) => [row.key, row]));
  const mintByWallet = new Map<string, string>();
  for (const { wallet, sgtMint, calls: total } of callers) {
    if (!sgtMint) continue;
    const attached = calls.filter((r) => r.sgtMint === sgtMint);
    // A wallet can attest another mint later. Only a rank that counts untagged calls can inherit them.
    if (attached.length < total) {
      mintByWallet.set(wallet, sgtMint);
      for (const row of attached) mintByWallet.set(row.call.caller, sgtMint);
    }
  }
  for (const row of calls) {
    const wallet = row.call.caller;
    const group = groups.get(callerKey(wallet, row.sgtMint ?? mintByWallet.get(wallet) ?? null));
    if (!group) return null;
    group.history.push(row);
  }
  const matchesRanks = callers.every((row) => row.calls === row.history.length &&
    row.resolved === row.history.filter((r) => r.status === "resolved").length);
  return matchesRanks ? callers : null;
}

export async function loadRoomCalls(room: string, signer: SessionSigner, signal?: AbortSignal, baseUrl?: string) {
  const reader = createBondReader({ signer, baseUrl });
  const query = `?room=${encodeURIComponent(room)}`;
  // A call can land or settle between the two GETs. Retry once and publish only a matching pair.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [board, history] = await Promise.all([
      reader.get(`calls/leaderboard${query}`, readBoard, signal),
      reader.get(`calls${query}`, readHistory, signal),
    ]);
    if (board.room !== room || history.room !== room || history.calls.some((r) => r.call.room !== room)) throw new InvalidMarketResponse();
    const rows = joinHistory(board.leaderboard, history.calls);
    if (rows) return rows;
  }
  throw new InvalidMarketResponse();
}
