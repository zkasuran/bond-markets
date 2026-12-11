import { createRoomSigner } from "../agent/room-signer.js";
import { callReturn, maturity, percent } from "../calls/score.js";
import { settleDueCalls } from "../calls/settlement.js";
import { callHash } from "../calls/spec.js";
import type { CallStore, StoredCall } from "../calls/store.js";
import type { PriceAt } from "../market/history.js";
import type { MarketService } from "../market/service.js";
import { shortAddress, tokenLabel } from "../market/token-label.js";
import { MARKET_ATTRIBUTION } from "../market/types.js";
import { roomNodeId } from "../rooms/signed-node.js";
import type { AlertRule, Sample } from "./rules.js";

export const SCOUT_DAILY_POSTS = 6;
const MAX_CLOSINGS_PER_TICK = 4;
const MAX_SPARK_POINTS = 24;
type ClosedCall = StoredCall & { exit: PriceAt };

/** A missing candle must not monopolize every tick while other rooms have calls due. */
export function createCallSweep(store: CallStore, priceAt: MarketService["priceAt"], now: () => number) {
  let offset = 0;
  return async (announced: readonly string[], canAccess: (room: string, did: string) => boolean) => {
    const at = Math.floor(now() / 1_000);
    let rows = store.list();
    const pending = rows.filter((r) => !r.exit && maturity(r) <= at && canAccess(r.call.room, r.call.did));
    if (pending.length) {
      const batch = Array.from({ length: Math.min(pending.length, MAX_CLOSINGS_PER_TICK) }, (_, i) => pending[(offset + i) % pending.length]);
      const attempted = await settleDueCalls(store, batch, at, priceAt, now);
      offset = (offset + attempted) % pending.length;
      rows = store.list();
    }
    const seen = new Set(announced);
    return rows.filter((r): r is ClosedCall => !!r.exit && !seen.has(r.signature) && maturity(r) <= at && canAccess(r.call.room, r.call.did))
      .sort((a, b) => maturity(a) - maturity(b) || a.signature.localeCompare(b.signature));
  };
}

export interface MoveCrossing { rule: AlertRule; sample: Sample; reference: Sample; history: readonly Sample[] }

// Keep both measured endpoints when a longer window has more samples than a phone chart needs.
function moveSpark({ history, reference, sample }: MoveCrossing) {
  const prices = [...history.filter((s) => s.at >= reference.at), sample].map((s) => s.priceUsd);
  if (prices.length <= MAX_SPARK_POINTS) return prices;
  return Array.from({ length: MAX_SPARK_POINTS }, (_, i) => prices[Math.round(i * (prices.length - 1) / (MAX_SPARK_POINTS - 1))]);
}

function displayReturn(score: ReturnType<typeof callReturn>): string {
  const short = percent(score, 2);
  const value = short === "0" ? percent(score) : short;
  if (value === "0" && score.n !== 0n) return score.n < 0n ? "a loss below 0.00000001%" : "a gain below 0.00000001%";
  return `${score.n < 0n ? "" : "+"}${value}%`;
}

export type ScoutEvent = { kind: "resolution"; row: ClosedCall } | ({ kind: "move" } & MoveCrossing);

function resolutionNote({ call, signature, cluster, entry, exit }: ClosedCall) {
  const symbol = tokenLabel(call.token);
  const score = callReturn(entry.priceUsd, exit.priceUsd, call.direction);
  const outcome = score.n === 0n ? "flat" : score.n > 0n ? "won" : "lost";
  const summary = `${call.direction} call: ${displayReturn(score)} in ${call.horizon}, ${outcome}.`;
  return {
    scoutEvent: "call_resolution" as const, body: `${shortAddress(call.caller)}'s ${symbol} ${summary}`,
    resolution: { signature, cluster, hash: callHash(call), token: call.token, symbol, caller: call.caller, did: call.did,
      direction: call.direction, horizon: call.horizon, entry, exit, returnPct: percent(score), outcome, summary },
    attribution: MARKET_ATTRIBUTION,
  };
}

function moveCard(crossing: MoveCrossing) {
  const { rule, sample, reference } = crossing;
  const symbol = tokenLabel(rule.token);
  const score = callReturn(reference.priceUsd, sample.priceUsd, "up");
  return {
    scoutEvent: "room_move" as const, body: `${symbol} moved ${displayReturn(score)} within ${rule.windowMinutes} min.`,
    address: rule.token, symbol, snapshotPriceUsd: sample.priceUsd, snapshotAt: new Date(sample.at).toISOString(),
    snapshotSpark: moveSpark(crossing), move: { ruleId: rule.id, threshold: rule.threshold, windowMinutes: rule.windowMinutes,
      referenceUsd: reference.priceUsd, referenceAt: new Date(reference.at).toISOString(), changePct: percent(score) },
    attribution: MARKET_ATTRIBUTION,
  };
}

export function createScoutSigner() {
  const sign = createRoomSigner("scout");
  return (roomId: string, event: ScoutEvent, now: number, cursor: number, lamport: number) => {
    const key = event.kind === "resolution" ? event.row.signature : event.rule.id;
    const base = { id: roomNodeId(cursor, key), roomId, parentId: null, lamport, createdAt: new Date(now).toISOString() };
    return event.kind === "resolution" ? sign({ ...base, type: "text" as const, payload: resolutionNote(event.row) })
      : sign({ ...base, type: "token_card" as const, payload: moveCard(event) });
  };
}

export type ScoutNode = ReturnType<ReturnType<typeof createScoutSigner>>;
