import { fromBaseUnits, MAX_AMOUNT_INPUT_LEN, MAX_U64, USDC_DECIMALS } from "../solana/usdc-amount";

/** The price of one USDC in the named currency at Coingecko's quote time. */
export interface FiatRate {
  currency: string;
  rate: string;
  asOf: string;
}

export interface FiatAmount extends FiatRate {
  amount: string;
}

export function splitCurrencies(phoneCurrency?: string | null): string[] {
  const phone = phoneCurrency?.toUpperCase() ?? "";
  return [...new Set([/^[A-Z]{3}$/.test(phone) ? phone : "USD", "INR", "USD", "EUR", "GBP", "JPY"])];
}

export function currencyDigits(currency: string): number {
  if (!/^[A-Z]{3}$/.test(currency) || currency.length !== 3) throw new Error("Choose a fiat currency.");
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function fiatMinorUnits(amount: string, digits: number): bigint {
  if (typeof amount !== "string" || amount.length > MAX_AMOUNT_INPUT_LEN || amount !== amount.trim() ||
      !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount)) throw new Error("Enter a decimal amount without grouping separators.");
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > digits) throw new Error(`Use at most ${digits} decimal places for this currency.`);
  const minor = BigInt((whole || "0") + fraction.padEnd(digits, "0"));
  if (minor <= 0n) throw new Error("Enter an amount greater than zero.");
  return minor;
}

/** Positive ratios round to nearest, with an exact half rounded up. */
export function roundedRatio(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

function roundedUsdc(fiat: FiatAmount): bigint {
  const digits = currencyDigits(fiat.currency);
  const minor = fiatMinorUnits(fiat.amount, digits);
  if (typeof fiat.rate !== "string" || fiat.rate.length > 256 || fiat.rate !== fiat.rate.trim() ||
      !/^\d+(?:\.\d+)?$/.test(fiat.rate) || !/[1-9]/.test(fiat.rate)) throw new Error("Refresh the USDC rate.");
  const [whole, fraction = ""] = fiat.rate.split(".");
  const divisor = BigInt(whole + fraction) * 10n ** BigInt(digits);
  return roundedRatio(minor * 10n ** BigInt(USDC_DECIMALS + fraction.length), divisor);
}

export function fiatToUsdcBase(fiat: FiatAmount): bigint {
  const base = roundedUsdc(fiat);
  if (base < 1n || base > MAX_U64) throw new Error("Enter an amount between one USDC base unit and the transfer maximum.");
  return base;
}

export function isFiatAmount(value: unknown): value is FiatAmount {
  if (!value || typeof value !== "object") return false;
  const fiat = value as FiatAmount;
  if (typeof fiat.currency !== "string" || typeof fiat.asOf !== "string" || fiat.asOf.length !== 24) return false;
  try {
    // An installment can receive a micro-USDC of a bill's rounding remainder even if its
    // fiat value alone would round to zero. Actual transfers still require a positive base.
    return new Date(fiat.asOf).toISOString() === fiat.asOf && roundedUsdc(fiat) <= MAX_U64;
  } catch {
    return false;
  }
}

export function quotedUsdc(fiat: FiatAmount): string {
  return fromBaseUnits(fiatToUsdcBase(fiat));
}
