import type { MarketPool, MarketResponse, TokenIdentity } from "./types.js";

export interface MarketDiscoverPool extends MarketPool {
  baseToken: TokenIdentity;
  priceUsd: string | null;
  change24hPct: string | null;
  volume24hUsd: string | null;
  safetyHint: string | null;
}

export type MarketPoolListResponse = MarketResponse<{ pools: MarketDiscoverPool[] }>;
export type MarketScreenPreset = "liquid_movers" | "fresh_but_liquid" | "big_volume";
export type MarketScreenResponse = MarketPoolListResponse & { preset: MarketScreenPreset };

export interface MarketStockMarket {
  address: string;
  coingeckoId: string;
  name: string | null;
  symbol: string | null;
  network: "solana";
  dex: string;
  dexName: string | null;
  quoteCoingeckoId: string | null;
  priceUsd: string;
  volumeUsd: string | null;
  tradedAt: string | null;
}

export interface MarketStock {
  id: string;
  name: string;
  symbol: string;
  assetType: "stock" | "commodity";
  imageUrl: string | null;
  referenceUnit: "share" | "troy_ounce";
  referencePriceUsd: string | null;
  markets: MarketStockMarket[];
}

export type MarketStocksResponse = MarketResponse<{ stocks: MarketStock[] }>;
