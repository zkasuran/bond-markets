import { MarketCache } from "../market/cache.js";
import { MAX_UNIX_SECONDS } from "../market/candles.js";
import { getCoingeckoClient, MarketError } from "../market/client.js";
import type { MarketServiceOptions } from "../market/service.js";
import { compareDecimals, decimal, isSolanaMint, label, marketResponse, object } from "../market/shape.js";

export const FIAT_CURRENCIES = ["usd", "inr", "eur", "gbp", "jpy"] as const;
type FiatCurrency = (typeof FIAT_CURRENCIES)[number];
const FIAT_TTL_MS = 60_000;
const WALLET_TTL_MS = 60_000;
const TOP_TOKENS = 5;
const USDC_BASE_UNITS = 1_000_000n;

function decimalParts(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: 10n ** BigInt(fraction.length) };
}

/** Convert validated inputs and round to the nearest USDC base unit. */
function fiatToUsdc(amount: string, fiatPerUsdc: string): string {
  const fiat = decimalParts(amount);
  const rate = decimalParts(fiatPerUsdc);
  const denominator = rate.units * fiat.scale;
  const micros = (fiat.units * rate.scale * USDC_BASE_UNITS + denominator / 2n) / denominator;
  const fraction = (micros % USDC_BASE_UNITS).toString().padStart(6, "0");
  return `${micros / USDC_BASE_UNITS}.${fraction}`;
}

function providerTime(raw: unknown): string | null {
  if (typeof raw !== "string" || !/^\d{1,12}$/.test(raw)) return null;
  const seconds = Number(raw);
  return seconds <= MAX_UNIX_SECONDS ? new Date(seconds * 1_000).toISOString() : null;
}

function walletSummary(raw: unknown, address: string) {
  const data = object(object(raw)?.data);
  if (data?.id !== address || data.type !== "wallet_pnl") throw new MarketError("upstream");
  const attrs = object(data.attributes);
  if (!attrs || attrs.wallet_address !== address || !Array.isArray(attrs.networks)
    || attrs.networks.some((item) => object(item)?.network !== "solana") || !Array.isArray(attrs.token_stats)) {
    throw new MarketError("upstream");
  }
  const realizedPnlUsd = decimal(attrs.total_realized_pnl_usd, true);
  const unrealizedPnlUsd = decimal(attrs.total_unrealized_pnl_usd, true);
  const tokenCount = typeof attrs.total_tokens === "number" && Number.isSafeInteger(attrs.total_tokens)
    && attrs.total_tokens >= 0 ? attrs.total_tokens : null;
  if (realizedPnlUsd === null || unrealizedPnlUsd === null || tokenCount === null) throw new MarketError("upstream");

  const tokens = attrs.token_stats.slice(0, TOP_TOKENS).flatMap((value) => {
    const row = object(value);
    if (row?.network !== "solana" || !isSolanaMint(row.address)) return [];
    return [{
      address: row.address,
      symbol: label(row.symbol),
      realizedPnlUsd: decimal(row.realized_pnl_usd, true),
      unrealizedPnlUsd: decimal(row.unrealized_pnl_usd, true),
    }];
  });
  return { address, realizedPnlUsd, unrealizedPnlUsd, tokenCount, tokens };
}

export function createScoutFinance({ client = getCoingeckoClient(), now = Date.now }: MarketServiceOptions = {}) {
  const wallets = new MarketCache<ReturnType<typeof walletSummary>>({ now });
  const rates = new MarketCache<{ rates: Partial<Record<FiatCurrency, string>>; rateAt: string | null }>({ now });

  return {
    async walletPnl(address: string) {
      const snapshot = await wallets.get(address, WALLET_TTL_MS, async () => walletSummary(await client.get(
        `/onchain/wallets/${address}/pnl`, { networks: "solana", per_page: TOP_TOKENS },
      ), address));
      return marketResponse(snapshot);
    },
    async fiatConvert(currency: FiatCurrency, amount: string) {
      const snapshot = await rates.get("usdc", FIAT_TTL_MS, async () => {
        const raw = await client.get("/simple/price", {
          ids: "usd-coin", vs_currencies: FIAT_CURRENCIES.join(","), include_last_updated_at: true,
        }, "source");
        const usdc = object(object(raw)?.["usd-coin"]);
        if (!usdc) throw new MarketError("upstream");
        const table: Partial<Record<FiatCurrency, string>> = {};
        for (const currency of FIAT_CURRENCIES) {
          const rate = decimal(usdc[currency]);
          if (rate !== null && compareDecimals(rate, "0") > 0) table[currency] = rate;
        }
        return { rates: table, rateAt: providerTime(usdc.last_updated_at) };
      });
      const fiatPerUsdc = snapshot.value.rates[currency];
      if (fiatPerUsdc === undefined) throw new MarketError("not_found");
      return marketResponse({ ...snapshot, value: {
        currency, amount, amountUsdc: fiatToUsdc(amount, fiatPerUsdc), fiatPerUsdc, rateAt: snapshot.value.rateAt,
      } });
    },
  };
}

type ScoutFinance = ReturnType<typeof createScoutFinance>;
let sharedFinance: ScoutFinance | undefined;

export function getScoutFinance(): ScoutFinance {
  return (sharedFinance ??= createScoutFinance());
}
