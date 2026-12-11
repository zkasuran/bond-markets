import { MarketError } from "./client.js";
import { compareDecimals, MAX_DECIMAL_LENGTH, object } from "./shape.js";

export const MAX_CANDLES = 1_000;
export const MAX_UNIX_SECONDS = 253_402_300_799; // Last second of ISO year 9999.
export type Candle = [t: number, open: string, high: string, low: string, close: string, volume: string];

/** Expand the provider's scientific notation without rounding sub-cent prices. */
function decimal(value: unknown): string {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || text.length > MAX_DECIMAL_LENGTH) throw new MarketError("upstream");
  const parts = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!parts) throw new MarketError("upstream");
  const [, whole, fraction = "", exponent] = parts;
  if (exponent === undefined) return text;

  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  if (point <= 0) {
    if (2 - point + digits.length > MAX_DECIMAL_LENGTH) throw new MarketError("upstream");
    return `0.${"0".repeat(-point)}${digits}`;
  }
  if (point > MAX_DECIMAL_LENGTH) throw new MarketError("upstream");
  if (point >= digits.length) return digits.padEnd(point, "0");
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

export function parseCandles(raw: unknown, address: string, seconds: number): Candle[] {
  const response = object(raw);
  const data = object(response?.data);
  const rows = object(data?.attributes)?.ohlcv_list;
  if (data?.type !== "ohlcv_request_response" || !Array.isArray(rows) || rows.length > MAX_CANDLES) {
    throw new MarketError("upstream");
  }
  if (!rows.length) return [];
  const meta = object(response?.meta);
  if (object(meta?.base)?.address !== address && object(meta?.quote)?.address !== address) throw new MarketError("upstream");

  const seen = new Set<number>();
  const candles: Candle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 6) throw new MarketError("upstream");
    const time = row[0];
    const t = typeof time === "string" && /^\d{1,12}$/.test(time) ? Number(time) : time;
    if (!Number.isSafeInteger(t) || t < 0 || t > MAX_UNIX_SECONDS || t % seconds !== 0 || seen.has(t)) {
      throw new MarketError("upstream");
    }
    const [open, high, low, close, volume] = row.slice(1).map(decimal);
    if (compareDecimals(low, "0") <= 0 || compareDecimals(open, low) < 0 || compareDecimals(open, high) > 0 ||
        compareDecimals(close, low) < 0 || compareDecimals(close, high) > 0) throw new MarketError("upstream");
    seen.add(t);
    candles.push([t, open, high, low, close, volume]);
  }
  return candles.sort((a, b) => a[0] - b[0]);
}
