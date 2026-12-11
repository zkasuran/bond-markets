export const FIAT_CHOICES = ["INR", "USD", "EUR", "GBP", "JPY"] as const;
export const DEFAULT_FIAT_PREFERENCE = "device";
export type FiatPreference = typeof DEFAULT_FIAT_PREFERENCE | typeof FIAT_CHOICES[number];

export function isFiatPreference(value: unknown): value is FiatPreference {
  return value === DEFAULT_FIAT_PREFERENCE || FIAT_CHOICES.some((code) => code === value);
}

export function deviceFiatCurrency(localeCurrency: string | null | undefined): string {
  const code = localeCurrency?.toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : "USD";
}
