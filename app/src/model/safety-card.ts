import { MAX_SAFETY_REASONS, SAFETY_LEVELS, type MarketSafetyResponse } from "../market/contracts";
import { isSolanaAddress } from "../market/reference";

export type SafetyLevel = MarketSafetyResponse["verdict"];
type SafetyReason = Pick<MarketSafetyResponse["reasons"][number], "code" | "level" | "text">;

/** A snapshot shared by a room member. Live checks cannot change its signed fields. */
export interface SafetyCardPayload {
  address: string;
  symbol: string | null;
  snapshotAt: string;
  stale: boolean;
  verdict: SafetyLevel;
  reasons: SafetyReason[];
}

const MAX_SYMBOL_LENGTH = 256;
const MAX_REASON_CODE_LENGTH = 64;
const MAX_REASON_TEXT_LENGTH = 512;
function isLevel(value: unknown): value is SafetyLevel {
  return SAFETY_LEVELS.some((level) => level === value);
}

function displayText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && value.trim().length > 0
    && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function isReason(value: unknown): value is SafetyReason {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { code, level, text } = value as Partial<SafetyReason>;
  return typeof code === "string" && code.length <= MAX_REASON_CODE_LENGTH && code === code.trim() && /^[a-z][a-z0-9_]*$/.test(code)
    && isLevel(level) && displayText(text, MAX_REASON_TEXT_LENGTH);
}

export function isSafetyCardPayload(value: unknown): value is SafetyCardPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { address, symbol, snapshotAt, stale, verdict, reasons } = value as Partial<SafetyCardPayload>;
  if (!isSolanaAddress(address) || (symbol !== null && !displayText(symbol, MAX_SYMBOL_LENGTH))
    || typeof snapshotAt !== "string" || snapshotAt.length !== 24 || !Number.isFinite(Date.parse(snapshotAt))
    || new Date(snapshotAt).toISOString() !== snapshotAt || typeof stale !== "boolean" || !isLevel(verdict)
    || !Array.isArray(reasons) || reasons.length > MAX_SAFETY_REASONS) return false;

  const codes = new Set<string>();
  for (const reason of reasons) {
    if (!isReason(reason) || codes.has(reason.code)) return false;
    codes.add(reason.code);
  }
  return true;
}

export function safetyCardSnapshot(report: MarketSafetyResponse): SafetyCardPayload | null {
  const { address, symbol, asOf, stale, verdict, reasons } = report;
  const snapshot = {
    address, symbol: displayText(symbol, MAX_SYMBOL_LENGTH) ? symbol : null, snapshotAt: asOf, stale, verdict,
    reasons: reasons.map(({ code, level, text }) => ({ code, level, text })),
  };
  return isSafetyCardPayload(snapshot) ? snapshot : null;
}
