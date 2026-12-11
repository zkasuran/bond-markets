import { MarketCache } from "./cache.js";
import { getMarketMetrics, MarketError, type MarketReader } from "./client.js";
import { marketResponse, MAX_DECIMAL_LENGTH, object } from "./shape.js";
import type { MarketFiatRates, MarketFiatResponse } from "./types.js";

const FIAT_TTL_MS = 20_000;
const MAX_CURRENCY_QUERY_LENGTH = 1_024;
// Fiat Currencies Support List for /simple/price (including its endpoint-specific currencies).
export const FIAT_CURRENCIES = [
  "aed", "amd", "aoa", "ars", "aud", "azn", "bam", "bdt", "bgn", "bhd", "bmd", "bob", "brl", "cad", "chf",
  "clp", "cny", "cop", "crc", "czk", "dkk", "dop", "egp", "etb", "eur", "gbp", "gel", "ghs", "gtq", "hkd",
  "hnl", "huf", "idr", "ils", "inr", "isk", "jmd", "jod", "jpy", "kes", "khr", "krw", "kwd", "kzt", "lbp",
  "lkr", "mad", "mdl", "mga", "mmk", "mxn", "myr", "ngn", "nok", "nzd", "pen", "pgk", "php", "pkr", "pln",
  "ron", "rub", "sar", "sek", "sgd", "svc", "thb", "try", "twd", "uah", "ugx", "usd", "uyu", "uzs", "vef",
  "vnd", "xaf", "xof", "zar", "zmw",
] as const;
const supported = new Set<string>(FIAT_CURRENCIES);
export class UnsupportedCurrencies extends MarketError {
  static readonly hint = `Supported fiat currencies: ${FIAT_CURRENCIES.join(", ")}.`;
  constructor() { super("bad_request", UnsupportedCurrencies.hint); }
}

function currencyList(input: unknown): string[] {
  if (typeof input !== "string" || input.length > MAX_CURRENCY_QUERY_LENGTH) {
    throw new UnsupportedCurrencies();
  }
  const codes = input.split(",").map((code) => code.trim().toLowerCase());
  if (!codes.every((code) => supported.has(code))) throw new UnsupportedCurrencies();
  return [...new Set(codes)].sort();
}

/** Expand the original JSON price literal to a positive plain decimal suitable for division. */
function fiatPrice(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_DECIMAL_LENGTH || value !== value.trim()) {
    throw new MarketError("upstream");
  }
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) throw new MarketError("upstream");
  const [, whole, fraction = "", exponent = "0"] = match;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  if (!/[1-9]/.test(digits) || Math.abs(point) > MAX_DECIMAL_LENGTH) throw new MarketError("upstream");

  let price: string;
  if (point <= 0) price = `0.${"0".repeat(-point)}${digits}`;
  else if (point >= digits.length) price = digits.padEnd(point, "0");
  else price = `${digits.slice(0, point)}.${digits.slice(point)}`;
  price = price.replace(/^0+(?=\d)/, "");
  if (price.length > MAX_DECIMAL_LENGTH) throw new MarketError("upstream");
  return price;
}

function quoteTime(seconds: unknown): number {
  if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) throw new MarketError("upstream");
  const time = new Date(seconds * 1_000).getTime();
  if (!Number.isFinite(time)) throw new MarketError("upstream");
  return time;
}

export function createFiatReader(client: MarketReader, now: () => number) {
  const cache = new MarketCache<{ rates: MarketFiatRates; asOf: string }>({ now, metrics: getMarketMetrics(client) });
  return async function fiat(input: unknown = "inr,usd,eur"): Promise<MarketFiatResponse> {
    const currencies = currencyList(input);
    const key = currencies.join(",");
    const snapshot = await cache.get(key, FIAT_TTL_MS, async () => {
      const raw = object(await client.get("/simple/price", {
        ids: "usd-coin,solana", vs_currencies: key, include_last_updated_at: true,
      }, { decimalFields: new Set(currencies) }));
      const usdc = object(raw?.["usd-coin"]);
      const sol = object(raw?.solana);
      if (!usdc || !sol) throw new MarketError("upstream");
      const rates: MarketFiatRates = {};
      for (const code of currencies) rates[code] = { usdc: fiatPrice(usdc[code]), sol: fiatPrice(sol[code]) };
      const time = Math.min(quoteTime(usdc.last_updated_at), quoteTime(sol.last_updated_at));
      return { rates, asOf: new Date(time).toISOString() };
    });
    return { ...marketResponse(snapshot), asOf: snapshot.value.asOf };
  };
}
