import { MARKET_ATTRIBUTION } from "../market/contracts";
import { isSolanaAddress } from "../market/reference";

export const ALERT_KINDS = ["price_above", "price_below", "move_pct", "liquidity_drop_pct"] as const;
export const MAX_ALERT_WINDOW = 60;
export const MAX_ALERT_DECIMAL = 256;
export type AlertKind = typeof ALERT_KINDS[number];

export interface AlertCondition {
  token: string;
  kind: AlertKind;
  threshold: string;
  windowMinutes: number | null;
}

export interface AlertPayload extends AlertCondition {
  ruleId: string;
  priceUsd: string;
  liquidityUsd: string | null;
  asOf: string;
  referenceUsd: string | null;
  referenceAt: string | null;
  attribution: typeof MARKET_ATTRIBUTION;
}

export function alertRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function isAlertRoom(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value);
}

export function isAlertRuleId(value: unknown): value is string {
  return typeof value === "string" && /^[\da-z-]{1,128}$/i.test(value);
}

export function isAlertTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function isDecimal(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_ALERT_DECIMAL && /^\d+(?:\.\d+)?$/.test(value) && value === value.trim();
}

export function isAlertThreshold(kind: AlertKind, value: unknown): value is string {
  if (!isDecimal(value) || !/[1-9]/.test(value)) return false;
  if (kind !== "liquidity_drop_pct") return true;
  const [whole, fraction = ""] = value.split(".");
  const amount = Number(whole);
  return amount < 100 || (amount === 100 && !/[1-9]/.test(fraction));
}

export function usesAlertWindow(kind: AlertKind): boolean {
  return kind === "move_pct" || kind === "liquidity_drop_pct";
}

export function isAlertWindow(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ALERT_WINDOW;
}

export function isAlertCondition(value: unknown): value is AlertCondition {
  const condition = alertRecord(value);
  const kind = ALERT_KINDS.find((candidate) => candidate === condition?.kind);
  return !!condition && !!kind && isSolanaAddress(condition.token) &&
    isAlertThreshold(kind, condition.threshold) &&
    (usesAlertWindow(kind) ? isAlertWindow(condition.windowMinutes) : condition.windowMinutes === null);
}

export function isAlertPayload(value: unknown): value is AlertPayload {
  const payload = alertRecord(value);
  const attribution = alertRecord(payload?.attribution);
  return !!payload && isAlertCondition(payload) && isAlertRuleId(payload.ruleId) &&
    isDecimal(payload.priceUsd) && (payload.liquidityUsd === null || isDecimal(payload.liquidityUsd)) &&
    isAlertTime(payload.asOf) && (payload.referenceUsd === null || isDecimal(payload.referenceUsd)) &&
    (payload.referenceAt === null || isAlertTime(payload.referenceAt)) &&
    attribution?.text === MARKET_ATTRIBUTION.text && attribution.url === MARKET_ATTRIBUTION.url;
}
