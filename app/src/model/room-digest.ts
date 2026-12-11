import { MARKET_ATTRIBUTION, MAX_PRICE_ADDRESSES } from "../market/contracts";
import { isSolanaAddress } from "../market/reference";
import { isAlertPayload, isAlertTime, type AlertPayload } from "./alert";

interface DigestMove {
  address: string;
  symbol: string | null;
  priceUsd: string | null;
  change24hPct: string | null;
}

export interface DigestCall {
  signature: string;
  token: string;
  caller: string;
  direction: "up" | "down";
  horizon: "24h" | "7d";
  openedAt: string;
  entryPriceUsd: string;
}

interface DigestResult extends DigestCall { resolvedAt: string; exitPriceUsd: string; returnPct: string }
interface FiredAlert { id: string; createdAt: string; payload: AlertPayload }
interface DigestTrending extends Omit<DigestMove, "address"> {
  token: string;
  pool: string;
  name: string | null;
  liquidityUsd: string | null;
  asOf: string;
}

export interface RoomDigestPayload {
  day: string;
  timeZone: string;
  since: string;
  until: string;
  watch: { total: number; asOf: string | null; tokens: DigestMove[] };
  calls: { openedCount: number; resolvedCount: number; pendingCount: number; opened: DigestCall[]; resolved: DigestResult[] };
  alerts: { count: number; fired: FiredAlert[] };
  trending: DigestTrending | null;
  attribution: typeof MARKET_ATTRIBUTION;
}

const MAX_ACTIVITY_ROWS = 5;
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

function record(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : undefined;
}

function count(value: unknown, minimum = 0): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function digits(value: unknown, max = 256): boolean {
  return typeof value === "string" && value.length <= max && DECIMAL.test(value) && value === value.trim();
}

function label(value: unknown, max: number): boolean {
  return value === null || (typeof value === "string" && value.length > 0 && value.length <= max);
}

function list(value: unknown, max: number, check: (item: unknown) => boolean): value is unknown[] {
  return Array.isArray(value) && value.length <= max && value.every(check);
}

function moveFigures(row: Record<string, unknown>, symbolLength: number): boolean {
  return label(row.symbol, symbolLength) && (row.priceUsd === null || digits(row.priceUsd)) &&
    (row.change24hPct === null || digits(row.change24hPct));
}

function move(value: unknown): boolean {
  const row = record(value);
  return !!row && isSolanaAddress(row.address) && moveFigures(row, 32);
}

function call(row: Record<string, unknown> | undefined): boolean {
  return !!row && typeof row.signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature) &&
    isSolanaAddress(row.token) && isSolanaAddress(row.caller) && (row.direction === "up" || row.direction === "down") &&
    (row.horizon === "24h" || row.horizon === "7d") && isAlertTime(row.openedAt) && digits(row.entryPriceUsd);
}

function result(value: unknown): boolean {
  const row = record(value);
  return !!row && call(row) && isAlertTime(row.resolvedAt) && digits(row.exitPriceUsd) && digits(row.returnPct, 520);
}

function firedAlert(value: unknown): boolean {
  const row = record(value);
  return !!row && typeof row.id === "string" && ID.test(row.id) && isAlertTime(row.createdAt) && isAlertPayload(row.payload);
}

function trendingPool(value: unknown): boolean {
  const row = record(value);
  return value === null || (!!row && isSolanaAddress(row.pool) && isSolanaAddress(row.token) && label(row.name, 256) &&
    moveFigures(row, 256) && (row.liquidityUsd === null || digits(row.liquidityUsd)) && isAlertTime(row.asOf));
}

export function isRoomDigestPayload(value: unknown): value is RoomDigestPayload {
  const digest = record(value);
  const watch = record(digest?.watch);
  const calls = record(digest?.calls);
  const alerts = record(digest?.alerts);
  const credit = record(digest?.attribution);
  return !!digest && typeof digest.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(digest.day) &&
    typeof digest.timeZone === "string" && digest.timeZone.length <= 64 && /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(digest.timeZone) &&
    isAlertTime(digest.since) && isAlertTime(digest.until) && digest.since < digest.until &&
    !!watch && (watch.asOf === null || isAlertTime(watch.asOf)) && list(watch.tokens, MAX_PRICE_ADDRESSES, move) && count(watch.total, watch.tokens.length) &&
    !!calls && list(calls.opened, MAX_ACTIVITY_ROWS, (item) => call(record(item))) && count(calls.openedCount, calls.opened.length) &&
    list(calls.resolved, MAX_ACTIVITY_ROWS, result) && count(calls.resolvedCount, calls.resolved.length) && count(calls.pendingCount) &&
    !!alerts && list(alerts.fired, MAX_ACTIVITY_ROWS, firedAlert) && count(alerts.count, alerts.fired.length) && trendingPool(digest.trending) &&
    credit?.text === MARKET_ATTRIBUTION.text && credit.url === MARKET_ATTRIBUTION.url;
}
