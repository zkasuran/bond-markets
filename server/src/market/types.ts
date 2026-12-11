export const MARKET_ATTRIBUTION = {
  text: "Powered by Coingecko API",
  url: "https://www.coingecko.com/en/api/?utm_source=bond-markets&utm_medium=referral",
} as const;

export interface MarketMeta {
  attribution: typeof MARKET_ATTRIBUTION;
  /** When the upstream data was fetched. Cached reads keep this timestamp. */
  fetchedAt: string;
  asOf: string;
  stale: boolean;
}

export type MarketResponse<T extends object> = T & MarketMeta;

/** USD values and percentage changes retain the provider's decimal precision. */
export interface MarketPrice {
  address: string;
  priceUsd: string;
  change24hPct: string | null;
  volume24hUsd: string | null;
  liquidityUsd: string | null;
  marketCapUsd: string | null;
}

export type MarketPricesResponse = MarketResponse<{ prices: MarketPrice[] }>;

export interface MarketPool {
  address: string;
  name: string | null;
  dex: string | null;
  createdAt: string | null;
  ageSeconds: number | null;
  liquidityUsd: string | null;
}

export interface TokenIdentity {
  address: string;
  name: string | null;
  symbol: string | null;
  imageUrl: string | null;
  coingeckoId: string | null;
}

export interface MarketToken extends TokenIdentity {
  priceUsd: string | null;
  change24hPct: string | null;
  volume24hUsd: string | null;
  liquidityUsd: string | null;
  fdvUsd: string | null;
  marketCapUsd: string | null;
  topPool: MarketPool | null;
  gtScore: number | null;
  /** Hourly USD closes ordered oldest to newest. */
  spark: string[];
}

export type MarketTokenResponse = MarketResponse<{ token: MarketToken }>;

export interface MarketSearchResult extends TokenIdentity {
  priceUsd: string | null;
  liquidityUsd: string | null;
  poolAddress: string | null;
}

export type MarketSearchResponse = MarketResponse<{ results: MarketSearchResult[] }>;
