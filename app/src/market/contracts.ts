import { isSolanaAddress } from "./reference";

export const MARKET_ATTRIBUTION = {
  text: "Powered by Coingecko API",
  url: "https://www.coingecko.com/en/api/?utm_source=bond-markets&utm_medium=referral",
} as const;

export const MARKET_SCREEN_PRESETS = ["liquid_movers", "fresh_but_liquid", "big_volume"] as const;
export type MarketScreenPreset = (typeof MARKET_SCREEN_PRESETS)[number];
export const MARKET_CHART_TIMEFRAMES = ["15m", "1h", "4h", "1d"] as const;
export type MarketChartTimeframe = (typeof MARKET_CHART_TIMEFRAMES)[number];
export const MAX_MARKET_CANDLES = 1_000;
export const MARKET_SPARK_POINTS = 48;
export const MAX_UNIX_SECONDS = 253_402_300_799;

export class InvalidMarketResponse extends Error {
  constructor() {
    super("Invalid Bond market response");
    this.name = "InvalidMarketResponse";
  }
}

type Reader<T> = (value: unknown) => T;

function object<S extends Record<string, Reader<unknown>>>(fields: S) {
  return (value: unknown): { [K in keyof S]: ReturnType<S[K]> } => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new InvalidMarketResponse();
    const input = value as Record<string, unknown>;
    const entries = Object.entries(fields).map(([key, read]) => [key, read(input[key])]);
    return Object.fromEntries(entries) as { [K in keyof S]: ReturnType<S[K]> };
  };
}

function array<T>(read: Reader<T>, max: number): Reader<T[]> {
  return (value) => {
    if (!Array.isArray(value) || value.length > max) throw new InvalidMarketResponse();
    return value.map(read);
  };
}

function nullable<T>(read: Reader<T>): Reader<T | null> {
  return (value) => value === null ? null : read(value);
}

function literal<T extends string>(...values: T[]): Reader<T> {
  return (value) => {
    const exact = values.find((choice) => choice === value);
    if (exact === undefined) throw new InvalidMarketResponse();
    return exact;
  };
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length > 4_096) throw new InvalidMarketResponse();
  return value;
}

function decimal(value: unknown): string {
  const raw = text(value);
  if (raw.length > 256 || !/^-?\d+(?:\.\d+)?$/.test(raw) || raw !== raw.trim()) throw new InvalidMarketResponse();
  return raw;
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new InvalidMarketResponse();
  return value;
}

function count(value: unknown): number {
  const n = number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new InvalidMarketResponse();
  return n;
}

function readHolderCount(value: unknown): number | null {
  return value == null ? null : count(value);
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new InvalidMarketResponse();
  return value;
}

function address(value: unknown): string {
  if (!isSolanaAddress(value)) throw new InvalidMarketResponse();
  return value;
}

function timestamp(value: unknown): string {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw) || !Number.isFinite(Date.parse(raw))) {
    throw new InvalidMarketResponse();
  }
  return raw;
}

const meta = {
  attribution: object({ text: literal(MARKET_ATTRIBUTION.text), url: literal(MARKET_ATTRIBUTION.url) }),
  fetchedAt: timestamp,
  asOf: timestamp,
  stale: boolean,
};
export const readMarketMeta = object(meta);
const nullableText = nullable(text);
const nullableDecimal = nullable(decimal);
const nullableNumber = nullable(number);
const poolFields = {
  address,
  name: nullableText,
  dex: nullableText,
  createdAt: nullable(timestamp),
  ageSeconds: nullableNumber,
  liquidityUsd: nullableDecimal,
};
const tokenFields = {
  address,
  name: nullableText,
  symbol: nullableText,
  imageUrl: nullableText,
  coingeckoId: nullableText,
};
const stats = { change24hPct: nullableDecimal, volume24hUsd: nullableDecimal, liquidityUsd: nullableDecimal };
const readPrice = object({ address, priceUsd: decimal, ...stats, marketCapUsd: nullableDecimal });
const readToken = object({
  ...tokenFields,
  priceUsd: nullableDecimal,
  ...stats,
  fdvUsd: nullableDecimal,
  marketCapUsd: nullableDecimal,
  holderCount: readHolderCount,
  topPool: nullable(object(poolFields)),
  gtScore: nullableNumber,
  spark: array(decimal, MARKET_SPARK_POINTS),
});

export type MarketCandle = [time: number, open: string, high: string, low: string, close: string, volume: string];

function readCandle(value: unknown): MarketCandle {
  if (!Array.isArray(value) || value.length !== 6) throw new InvalidMarketResponse();
  const [time, open, high, low, close, volume] = value;
  if (!Number.isSafeInteger(time) || time < 0 || time > MAX_UNIX_SECONDS) throw new InvalidMarketResponse();
  return [time, decimal(open), decimal(high), decimal(low), decimal(close), decimal(volume)];
}

const readSearchResult = object({
  ...tokenFields, priceUsd: nullableDecimal, liquidityUsd: nullableDecimal, poolAddress: nullable(address),
});
const readTradeCounts = object({ buys: number, sells: number });
const readLaunchpad = object({ completed: nullable(boolean), graduationPct: nullableNumber });
export const SAFETY_LEVELS = ["ok", "caution", "danger", "unknown"] as const;
const safetyLevel = literal(...SAFETY_LEVELS);

function readSafetyValue(value: unknown) {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return text(value);
  if (typeof value === "number") return number(value);
  return value && typeof value === "object" && "buys" in value ? readTradeCounts(value) : readLaunchpad(value);
}

const readSafetyReason = object({ code: text, level: safetyLevel, text, value: readSafetyValue });
const readSafetyFacts = object({
  honeypot: nullable(boolean),
  freezeAuthority: nullable(boolean),
  mintAuthority: nullable(boolean),
  gtScore: nullableNumber,
  gtScoreDetails: object({
    pool: nullableNumber, transaction: nullableNumber, creation: nullableNumber, info: nullableNumber, holders: nullableNumber,
  }),
  holderCount: nullableNumber,
  topHolderPct: nullableDecimal,
  topTenHoldersPct: nullableDecimal,
  developerHoldingPct: nullableDecimal,
  marketCapUsd: nullableDecimal,
  fdvUsd: nullableDecimal,
  topPool: nullable(object({ ...poolFields, trades1h: nullable(readTradeCounts), trades24h: nullable(readTradeCounts) })),
  launchpad: nullable(readLaunchpad),
});
const pools = array(object({
  ...poolFields,
  baseToken: object(tokenFields),
  priceUsd: nullableDecimal,
  change24hPct: nullableDecimal,
  volume24hUsd: nullableDecimal,
  safetyHint: nullableText,
}), 20);
const readStockMarket = object({
  address, coingeckoId: text, name: nullableText, symbol: nullableText, network: literal("solana"),
  dex: text, dexName: nullableText, quoteCoingeckoId: nullableText, priceUsd: decimal,
  volumeUsd: nullableDecimal, tradedAt: nullable(timestamp),
});
const stockFields = {
  id: text, name: text, symbol: text, assetType: literal("stock", "commodity"),
  referenceUnit: literal("share", "troy_ounce"), referencePriceUsd: nullableDecimal,
};
const readStock = object({ ...stockFields, imageUrl: nullableText, markets: array(readStockMarket, 100) });
export const readStockQuote = object({
  ...stockFields, market: readStockMarket, asOf: timestamp, stale: boolean, attribution: meta.attribution,
});

export const MAX_PRICE_ADDRESSES = 30;
export const readMarketPrices = object({ ...meta, prices: array(readPrice, MAX_PRICE_ADDRESSES) });
export const readMarketPriceEvent = object({ address, priceUsd: decimal, at: timestamp });
export const readMarketToken = object({ ...meta, token: readToken });
export const readMarketOhlcv = object({
  ...meta, address, tf: literal(...MARKET_CHART_TIMEFRAMES), candles: array(readCandle, MAX_MARKET_CANDLES),
});
export const readMarketTrades = object({
  ...meta, address, trades: array(object({ id: text, side: literal("buy", "sell"), volumeUsd: decimal, tradedAt: timestamp }), 10),
});
export const MARKET_PRICE_AT_INTERVALS = { "1m": 60, "5m": 300, "15m": 900 } as const;
export const readMarketPriceAt = object({
  priceUsd: decimal, at: timestamp, tf: literal("1m", "5m", "15m"), poolAddress: address,
});
export const readMarketSearch = object({ ...meta, results: array(readSearchResult, 21) });
export const MAX_SAFETY_REASONS = 32;
export const readMarketSafety = object({
  ...meta, address, symbol: nullableText, verdict: safetyLevel, reasons: array(readSafetyReason, MAX_SAFETY_REASONS), facts: readSafetyFacts,
});
const MAX_WALLET_MOVERS = 10;
const MAX_WALLET_SYMBOL_LENGTH = 256;
export const readMarketWalletPnl = object({
  ...meta, address, totalRealizedPnlUsd: decimal, totalUnrealizedPnlUsd: decimal, totalTokens: count, tokensRanked: count,
  topTokens: array(object({
    address, symbol: nullableText, realizedPnlUsd: decimal, unrealizedPnlUsd: nullableDecimal,
    averageBuyPriceUsd: nullableDecimal, averageSellPriceUsd: nullableDecimal,
  }), MAX_WALLET_MOVERS),
});

/** Scout summaries carry a shorter list. Wallet lookups and signed receipts require the full ranking. */
export function readWalletPnlSnapshot(value: unknown) {
  const result = readMarketWalletPnl(value);
  const { tokensRanked, totalTokens, topTokens } = result;
  if (tokensRanked > totalTokens || topTokens.length !== Math.min(tokensRanked, MAX_WALLET_MOVERS) ||
      topTokens.some(({ symbol }) => symbol !== null && symbol.length > MAX_WALLET_SYMBOL_LENGTH) ||
      new Set(topTokens.map((token) => token.address)).size !== topTokens.length ||
      new Date(result.asOf).toISOString() !== result.asOf || new Date(result.fetchedAt).toISOString() !== result.fetchedAt) {
    throw new InvalidMarketResponse();
  }
  return result;
}

export const readMarketPools = object({ ...meta, pools });
export const readMarketScreen = object({ ...meta, preset: literal(...MARKET_SCREEN_PRESETS), pools });
export const readMarketStocks = object({ ...meta, stocks: array(readStock, 100) });

export function readMarketFiat(currency: string, value: unknown) {
  const code = currency.toLowerCase();
  const rate = object({ usdc: decimal, sol: decimal });
  const response = object({ ...meta, rates: object({ [code]: rate }) })(value);
  const price = response.rates[code].usdc;
  if (price.startsWith("-") || !/[1-9]/.test(price)) throw new InvalidMarketResponse();
  return { currency: code.toUpperCase(), rate: price, asOf: response.asOf, stale: response.stale };
}

export type MarketPricesResponse = ReturnType<typeof readMarketPrices>;
export type MarketTokenResponse = ReturnType<typeof readMarketToken>;
export type MarketOhlcvResponse = ReturnType<typeof readMarketOhlcv>;
export type MarketTradesResponse = ReturnType<typeof readMarketTrades>;
export type MarketPriceAtResponse = ReturnType<typeof readMarketPriceAt>;
export type MarketSearchResponse = ReturnType<typeof readMarketSearch>;
export type MarketSafetyResponse = ReturnType<typeof readMarketSafety>;
export type MarketPoolListResponse = ReturnType<typeof readMarketPools>;
export type MarketScreenResponse = ReturnType<typeof readMarketScreen>;
export type MarketStocksResponse = ReturnType<typeof readMarketStocks>;
export type MarketWalletPnlResponse = ReturnType<typeof readWalletPnlSnapshot>;
export type MarketWalletMover = MarketWalletPnlResponse["topTokens"][number];
export type MarketMeta = Pick<MarketPricesResponse, keyof typeof meta>;
export type MarketPrice = ReturnType<typeof readPrice>;
export type MarketPriceEvent = ReturnType<typeof readMarketPriceEvent>;
export type MarketToken = ReturnType<typeof readToken>;
export type MarketSearchResult = ReturnType<typeof readSearchResult>;
export type MarketDiscoverPool = ReturnType<typeof pools>[number];
export type MarketStock = ReturnType<typeof readStock>;

export const marketFields = { object, array, nullable, literal, address, decimal, boolean, timestamp, text };
