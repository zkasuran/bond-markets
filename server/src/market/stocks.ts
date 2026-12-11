import { MarketError, type CoingeckoClient } from "./client.js";
import type { MarketStock, MarketStockMarket } from "./discover-types.js";
import { decimal, imageUrl, isSolanaMint, isoTimestamp, label, object } from "./shape.js";

// Four assets keep a cold Discover load within the shared request budget.
const DISCOVER_ASSETS = [
  { id: "apple", assetType: "stock" },
  { id: "nvidia", assetType: "stock" },
  { id: "tesla", assetType: "stock" },
  { id: "gold", assetType: "commodity" },
] as const;

const SOLANA_DEXES = new Set([
  "raydium", "raydium-clmm", "meteora", "meteora-damm-v2", "orca", "pancakeswap-v3-solana", "byreal",
]);
const ONE_OUNCE_GOLD = new Set(["pax-gold", "tether-gold-tokens"]);
const MAX_TICKERS = 100;

type DiscoverAsset = (typeof DISCOVER_ASSETS)[number];
type MarketClient = Pick<CoingeckoClient, "get">;
type StockListing = Omit<MarketStock, "referencePriceUsd">;
type SolanaAssetToken = Pick<MarketStockMarket, "address" | "coingeckoId" | "name" | "symbol">;

function usd(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return decimal(value.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 17 }));
}

function solanaTokens(raw: unknown, assetType: MarketStock["assetType"]): Map<string, SolanaAssetToken> {
  const tokens = new Map<string, SolanaAssetToken>();
  if (!Array.isArray(raw)) return tokens;

  for (const item of raw) {
    const token = object(item);
    const coinId = label(token?.id);
    const address = object(token?.platforms)?.solana;
    if (!coinId || !isSolanaMint(address)) continue;
    if (assetType === "commodity" && !ONE_OUNCE_GOLD.has(coinId)) continue;
    tokens.set(coinId, { address, coingeckoId: coinId, name: label(token?.name), symbol: label(token?.symbol) });
  }
  return tokens;
}

function solanaMarkets(raw: unknown, tokens: Map<string, SolanaAssetToken>): MarketStockMarket[] {
  const tickers = object(raw)?.tickers;
  if (!Array.isArray(tickers)) throw new MarketError("upstream");
  const markets: MarketStockMarket[] = [];

  for (const item of tickers.slice(0, MAX_TICKERS)) {
    const ticker = object(item);
    const market = object(ticker?.market);
    const dex = market?.identifier;
    if (!ticker || typeof dex !== "string" || !SOLANA_DEXES.has(dex)) continue;
    if (ticker.is_anomaly !== false || ticker.is_stale !== false) continue;
    const token = typeof ticker.coin_id === "string" ? tokens.get(ticker.coin_id) : undefined;
    // The ticker API can uppercase DEX pair addresses. Use the canonical mint from the asset's Solana platform.
    if (!token || (ticker.base !== token.address && ticker.base !== token.address.toUpperCase())) continue;
    const priceUsd = usd(object(ticker.converted_last)?.usd);
    if (priceUsd === null || priceUsd === "0") continue;

    markets.push({
      ...token,
      network: "solana",
      dex,
      dexName: label(market?.name),
      quoteCoingeckoId: label(ticker.target_coin_id),
      priceUsd,
      volumeUsd: usd(object(ticker.converted_volume)?.usd),
      tradedAt: isoTimestamp(ticker.last_traded_at),
    });
  }
  return markets;
}

async function loadStock(client: MarketClient, { id, assetType }: DiscoverAsset): Promise<StockListing | null> {
  const path = `/rwas/${id}`;
  try {
    const detail = object(await client.get(path, { tokens: true }));
    const name = label(detail?.name);
    const symbol = label(detail?.symbol);
    if (detail?.id !== id || detail.asset_type !== assetType || !name || !symbol) throw new MarketError("upstream");
    const tokens = solanaTokens(detail.tokens, assetType);
    if (!tokens.size) return null;

    const raw = await client.get(`${path}/tickers`, { dex_pair_format: "contract_address", order: "volume_desc" });
    const markets = solanaMarkets(raw, tokens);
    if (!markets.length) return null;
    return {
      id, name, symbol, assetType, markets,
      imageUrl: imageUrl(object(detail.image)?.large),
      referenceUnit: assetType === "stock" ? "share" : "troy_ounce",
    };
  } catch (error) {
    if (error instanceof MarketError && error.code === "not_found") return null;
    throw error;
  }
}

export async function loadSolanaStocks(client: MarketClient): Promise<MarketStock[]> {
  const catalog = await client.get("/rwas/list");
  if (!Array.isArray(catalog)) throw new MarketError("upstream");
  const listed = DISCOVER_ASSETS.filter(({ id, assetType }) => catalog.some((item) => {
    const asset = object(item);
    return asset?.id === id && asset.asset_type === assetType;
  }));
  const stocks = (await Promise.all(listed.map((asset) => loadStock(client, asset)))).filter((stock) => stock !== null);
  if (!stocks.length) return [];

  // The RWA detail's tokenized market price is an aggregate of tokens. The underlyings endpoint supplies the reference.
  const raw = await client.get("/derivatives/underlyings", {
    underlying_type: "rwa",
    rwa_ids: stocks.map(({ id }) => id).join(","),
  });
  if (!Array.isArray(raw)) throw new MarketError("upstream");
  return stocks.map((stock) => {
    const reference = raw.map(object).find((row) => row?.id === stock.id && row.underlying_type === "rwa");
    const price = usd(reference?.current_price);
    return { ...stock, referencePriceUsd: price === "0" ? null : price };
  });
}
