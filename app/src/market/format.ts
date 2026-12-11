import { getLocales } from "expo-localization";

type MarketValue = string | number | null | undefined;
type Amount = number | Intl.StringNumericLiteral;

const UNAVAILABLE = "N/A";
const USD = { style: "currency", currency: "USD" } as const;
const SIGNED_PERCENT = {
  style: "percent",
  signDisplay: "always",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
} as const;

function amountForDisplay(value: MarketValue): Amount | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.length > 256 || value !== value.trim()) return null;
  return /^[+-]?\d+(?:\.\d+)?$/.test(value) ? (value as Intl.StringNumericLiteral) : null;
}

function numberFormatter(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale, options);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return new Intl.NumberFormat("en-US", options);
  }
}

function formatUsd(
  value: MarketValue, locale: string, signDisplay: "auto" | "exceptZero", maximumFractionDigits = 2,
): string {
  const amount = amountForDisplay(value);
  if (amount === null) return UNAVAILABLE;
  const magnitude = Math.abs(Number(amount));
  const precision = magnitude > 0 && magnitude < 0.01
    ? { minimumSignificantDigits: 4, maximumSignificantDigits: 4 }
    : { maximumFractionDigits };
  return numberFormatter(locale, { ...USD, ...precision, signDisplay }).format(amount);
}

export function formatPriceUsd(value: MarketValue, locale = getLocales()[0].languageTag, maximumFractionDigits = 2): string {
  return formatUsd(value, locale, "auto", maximumFractionDigits);
}

export function formatSignedUsd(value: MarketValue, locale = getLocales()[0].languageTag): string {
  return formatUsd(value, locale, "exceptZero");
}

export function formatCompactUsd(value: MarketValue, locale = getLocales()[0].languageTag): string {
  const amount = amountForDisplay(value);
  if (amount === null) return UNAVAILABLE;
  if (Math.abs(Number(amount)) < 1_000) return formatPriceUsd(amount, locale);
  return numberFormatter(locale, { ...USD, notation: "compact", maximumFractionDigits: 2 }).format(amount);
}

export function formatPoolAge(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return UNAVAILABLE;
  const units = [[86_400, "day"], [3_600, "hour"], [60, "minute"]] as const;
  for (const [size, name] of units) {
    const count = Math.floor(seconds / size);
    if (count > 0) return `${count.toLocaleString()} ${name}${count === 1 ? "" : "s"}`;
  }
  return "Under one minute";
}

/** Market change values are percentage points: 12.3 is +12.30%. */
export function formatSignedPercent(value: MarketValue, locale = getLocales()[0].languageTag): string {
  const amount = amountForDisplay(value);
  if (amount === null) return UNAVAILABLE;
  const fraction = Number(amount) / 100;
  return numberFormatter(locale, SIGNED_PERCENT).format(fraction === 0 ? 0 : fraction);
}

/** Keep the direction even when rounding the difference to basis points gives zero. */
export function comparePrices(current: string | undefined, baseline: string | null) {
  if (!current || !baseline) return null;
  const [before, beforeFrac = ""] = baseline.split(".");
  const [after, afterFrac = ""] = current.split(".");
  const scale = Math.max(beforeFrac.length, afterFrac.length);
  const entry = BigInt(before + beforeFrac.padEnd(scale, "0"));
  if (entry <= 0n) return null;
  const delta = BigInt(after + afterFrac.padEnd(scale, "0")) - entry;
  const basisPoints = ((delta < 0n ? -delta : delta) * 10_000n + entry / 2n) / entry;
  const percent = `${delta < 0n ? "-" : ""}${basisPoints / 100n}.${(basisPoints % 100n).toString().padStart(2, "0")}`;
  return { sign: delta < 0n ? -1 : delta > 0n ? 1 : 0, percent };
}

export function priceChangePercent(current: string | undefined, baseline: string): string | null {
  return comparePrices(current, baseline)?.percent ?? null;
}

export function formatMarketTime(iso: string): string {
  return iso.slice(0, 19).replace("T", " ") + " UTC";
}

/** Use the device's currency unless the caller specifies one. */
export function formatFiat(value: MarketValue, currency?: string, locale?: string): string {
  const amount = amountForDisplay(value);
  if (amount === null) return UNAVAILABLE;
  const device = getLocales()[0];
  const code = currency?.toUpperCase() ?? device.currencyCode ?? "USD";
  if (!/^[A-Z]{3}$/.test(code)) return UNAVAILABLE;
  return numberFormatter(locale ?? device.languageTag, { style: "currency", currency: code }).format(amount);
}
