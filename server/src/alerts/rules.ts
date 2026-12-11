import { compareDecimals, decimal, isSolanaMint, object } from "../market/shape.js";

export const MINUTE = 60_000;
export const COOLDOWN_MS = 30 * MINUTE;
export const MAX_WINDOW_MINUTES = 60;
export const MAX_DEVICE_RULES = 50;
export const MAX_RULES = 2_000;

export type AlertKind = "price_above" | "price_below" | "move_pct" | "liquidity_drop_pct";

export interface RuleInput {
  room: string;
  token: string;
  kind: AlertKind;
  threshold: string;
  windowMinutes: number | null;
}

export interface AlertRule extends RuleInput {
  id: string;
  createdAt: string;
}

export interface Sample {
  at: number;
  priceUsd: string;
  liquidityUsd: string | null;
}

export class AlertError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

export function validRoom(room: unknown): room is string {
  return typeof room === "string" && room.length > 0 && room.length <= 128 && room === room.trim() && !/[\p{Cc}\p{Cs}]/u.test(room);
}

export function parseRule(input: unknown): RuleInput {
  const body = object(input);
  if (!body || Object.keys(body).some((key) => !["room", "token", "kind", "threshold", "windowMinutes"].includes(key))) {
    throw new AlertError(400, "Expected a room, token, rule kind and decimal threshold.");
  }
  const { room, token, kind, windowMinutes } = body;
  const threshold = decimal(body.threshold);
  if (!validRoom(room) || !isSolanaMint(token)) throw new AlertError(400, "Check the room and Solana mint.");
  if (threshold === null || compareDecimals(threshold, "0") <= 0) throw new AlertError(400, "Use a positive decimal string for the threshold.");
  if (kind === "price_above" || kind === "price_below") {
    if (windowMinutes != null) throw new AlertError(400, "A price level has no time window.");
    return { room, token, kind, threshold, windowMinutes: null };
  }
  if (kind !== "move_pct" && kind !== "liquidity_drop_pct") throw new AlertError(400, "Choose a supported alert kind.");
  if (kind === "liquidity_drop_pct" && compareDecimals(threshold, "100") > 0) throw new AlertError(400, "A liquidity drop cannot exceed 100 percent.");
  const minutes = kind === "liquidity_drop_pct" && windowMinutes === undefined ? MAX_WINDOW_MINUTES : windowMinutes;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_WINDOW_MINUTES) {
    throw new AlertError(400, `Set a window of 1 to ${MAX_WINDOW_MINUTES} minutes.`);
  }
  return { room, token, kind, threshold, windowMinutes: minutes };
}

function parts(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: 10n ** BigInt(fraction.length) };
}

// Cross multiply |current - base| * 100 >= base * percent. No rounding of dust prices.
function moved(base: string, current: string, percent: string, strict: boolean): boolean {
  const a = parts(base), b = parts(current), pct = parts(percent);
  const difference = b.units * a.scale - a.units * b.scale;
  const distance = difference < 0n ? -difference : difference;
  const margin = distance * 100n * pct.scale - a.units * b.scale * pct.units;
  return strict ? margin > 0n : margin >= 0n;
}

export interface Match {
  active: boolean;
  reference: Sample | null;
}

/** History is oldest first. The current quote has not yet been appended. */
export function matchRule(rule: AlertRule, sample: Sample, history: readonly Sample[], strictMove = false): Match | null {
  if (rule.windowMinutes === null) {
    const side = compareDecimals(sample.priceUsd, rule.threshold);
    return { active: rule.kind === "price_above" ? side > 0 : side < 0, reference: history.at(-1) ?? null };
  }
  const liquidity = rule.kind === "liquidity_drop_pct";
  const field = liquidity ? "liquidityUsd" : "priceUsd";
  const current = sample[field];
  if (current === null) return null; // An unknown reserve cannot fire or rearm a rule.
  const start = Math.max(Date.parse(rule.createdAt), sample.at - rule.windowMinutes * MINUTE);
  let low: Sample | null = null;
  let high: Sample | null = null;
  for (const prior of history) {
    const value = prior[field];
    if (prior.at < start || value === null || compareDecimals(value, "0") <= 0) continue;
    if (!high || compareDecimals(value, high[field]) > 0) high = prior;
    if (!liquidity && (!low || compareDecimals(value, low[field]) < 0)) low = prior;
  }
  if (high && compareDecimals(high[field], current) > 0 && moved(high[field]!, current, rule.threshold, strictMove)) {
    return { active: true, reference: high };
  }
  if (low && compareDecimals(low[field], current) < 0 && moved(low[field]!, current, rule.threshold, strictMove)) {
    return { active: true, reference: low };
  }
  return { active: false, reference: null };
}
