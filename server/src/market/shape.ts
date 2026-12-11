import { isAddress } from "@solana/kit";
import type { CachedValue } from "./cache.js";
import { MarketError } from "./client.js";
import type { MarketDiscoverPool } from "./discover-types.js";
import {
  MARKET_ATTRIBUTION,
  type MarketPool,
  type MarketPrice,
  type MarketResponse,
  type MarketSearchResult,
  type MarketToken,
} from "./types.js";

const SOLANA_PREFIX = "solana_";
export const MAX_DECIMAL_LENGTH = 256;
const MAX_LABEL_LENGTH = 256;
const MAX_IMAGE_URL_LENGTH = 2_048;
const MAX_SEARCH_POOLS = 20;
const MAX_DISCOVER_POOLS = 20;
const LOW_LIQUIDITY_USD = "10000";
const FRESH_POOL_SECONDS = 24 * 60 * 60;

export type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as JsonObject;
}

export function label(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH || /\p{Cc}/u.test(value)) return null;
  return value.trim() || null;
}

export function imageUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_IMAGE_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function decimal(value: unknown, signed = false): string | null {
  if (typeof value !== "string" || value.length > MAX_DECIMAL_LENGTH) return null;
  const pattern = signed ? /^-?\d+(?:\.\d+)?$/ : /^\d+(?:\.\d+)?$/;
  return pattern.test(value) && value === value.trim() ? value : null;
}

export function isoTimestamp(value: unknown): string | null {
  const time = label(value);
  const ms = time && /^\d{4}-\d{2}-\d{2}T/.test(time) ? Date.parse(time) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function isSolanaMint(value: unknown): value is string {
  return typeof value === "string" && isAddress(value);
}

export function solanaResourceAddress(value: JsonObject | undefined, type: "token" | "pool"): string | null {
  if (value?.type !== type || typeof value.id !== "string" || !value.id.startsWith(SOLANA_PREFIX)) return null;
  const address = value.id.slice(SOLANA_PREFIX.length);
  return isSolanaMint(address) ? address : null;
}

export function relationship(value: JsonObject, name: string): unknown {
  return object(object(value.relationships)?.[name])?.data;
}

export function tokenResource(raw: unknown, address: string) {
  const data = object(raw)?.data;
  if (data === null) throw new MarketError("not_found");
  const token = object(data);
  const attrs = object(token?.attributes);
  if (!token || solanaResourceAddress(token, "token") !== address || attrs?.address !== address) {
    throw new MarketError("upstream");
  }
  return { token, attrs };
}

export function marketResponse<T extends object>({ value, asOf, stale }: CachedValue<T>): MarketResponse<T> {
  return { ...value, attribution: MARKET_ATTRIBUTION, fetchedAt: asOf, asOf, stale };
}

export function mapPrices(raw: unknown, addresses: readonly string[]): MarketPrice[] {
  const attrs = object(object(object(raw)?.data)?.attributes);
  const prices = object(attrs?.token_prices);
  if (!prices) throw new MarketError("upstream");
  const changes = object(attrs?.h24_price_change_percentage);
  const volumes = object(attrs?.h24_volume_usd);
  const reserves = object(attrs?.total_reserve_in_usd);
  const caps = object(attrs?.market_cap_usd);

  const rows: MarketPrice[] = [];
  for (const address of addresses) {
    const price = prices[address];
    if (price === null || price === undefined) continue;
    const priceUsd = decimal(price);
    if (priceUsd === null) throw new MarketError("upstream");
    rows.push({
      address,
      priceUsd,
      change24hPct: decimal(changes?.[address], true),
      volume24hUsd: decimal(volumes?.[address]),
      liquidityUsd: decimal(reserves?.[address]),
      marketCapUsd: decimal(caps?.[address]),
    });
  }
  return rows;
}

export function topPool(raw: unknown, token: JsonObject): JsonObject | undefined {
  const links = relationship(token, "top_pools");
  const id = Array.isArray(links) ? object(links[0])?.id : undefined;
  const included = object(raw)?.included;
  if (typeof id !== "string" || !Array.isArray(included)) return undefined;
  return object(included.find((entry) => object(entry)?.id === id && object(entry)?.type === "pool"));
}

export function mapPool(pool: JsonObject | undefined, now: number): MarketPool | null {
  const address = solanaResourceAddress(pool, "pool");
  const attrs = object(pool?.attributes);
  if (!pool || !address || attrs?.address !== address) return null;
  const createdAt = isoTimestamp(attrs.pool_created_at);
  return {
    address,
    name: label(attrs.name),
    dex: label(object(relationship(pool, "dex"))?.id),
    createdAt,
    ageSeconds: createdAt === null ? null : Math.max(0, Math.floor((now - Date.parse(createdAt)) / 1_000)),
    liquidityUsd: decimal(attrs.reserve_in_usd),
  };
}

export function mapToken(raw: unknown, info: unknown, address: string, now: number): Omit<MarketToken, "spark"> {
  const { token, attrs } = tokenResource(raw, address);
  const meta = info === null || object(info)?.data === null ? undefined : tokenResource(info, address).attrs;
  const pool = topPool(raw, token);
  const mappedPool = mapPool(pool, now);
  const isBase = pool && solanaResourceAddress(object(relationship(pool, "base_token")), "token") === address;
  const poolAttrs = mappedPool && isBase ? object(pool.attributes) : undefined;
  const score = meta?.gt_score;
  const holders = object(meta?.holders)?.count;
  return {
    address,
    name: label(attrs.name) ?? label(meta?.name),
    symbol: label(attrs.symbol) ?? label(meta?.symbol),
    imageUrl: imageUrl(attrs.image_url) ?? imageUrl(meta?.image_url),
    coingeckoId: label(attrs.coingecko_coin_id) ?? label(meta?.coingecko_coin_id),
    priceUsd: decimal(attrs.price_usd),
    change24hPct: decimal(object(poolAttrs?.price_change_percentage)?.h24, true),
    volume24hUsd: decimal(object(attrs.volume_usd)?.h24),
    liquidityUsd: decimal(attrs.total_reserve_in_usd),
    fdvUsd: decimal(attrs.fdv_usd),
    marketCapUsd: decimal(attrs.market_cap_usd),
    holderCount: typeof holders === "number" && Number.isSafeInteger(holders) && holders >= 0 ? holders : null,
    topPool: mappedPool,
    gtScore: typeof score === "number" && score >= 0 && score <= 100 ? score : null,
  };
}

/** Compare unsigned decimal strings without rounding them to JavaScript numbers. */
export function compareDecimals(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  const [wholeA, fractionA = ""] = a.replace(/^0+(?=\d)/, "").split(".");
  const [wholeB, fractionB = ""] = b.replace(/^0+(?=\d)/, "").split(".");
  if (wholeA.length !== wholeB.length) return wholeA.length - wholeB.length;
  if (wholeA !== wholeB) return wholeA < wholeB ? -1 : 1;
  const width = Math.max(fractionA.length, fractionB.length);
  const left = fractionA.padEnd(width, "0");
  const right = fractionB.padEnd(width, "0");
  return left === right ? 0 : left < right ? -1 : 1;
}

function includedSolanaTokens(included: unknown): Map<string, JsonObject> {
  const metadata = new Map<string, JsonObject>();
  if (!Array.isArray(included)) return metadata;
  for (const item of included) {
    const resource = object(item);
    const address = solanaResourceAddress(resource, "token");
    const attrs = object(resource?.attributes);
    if (address && attrs?.address === address) metadata.set(address, attrs);
  }
  return metadata;
}

function poolSafetyHint(pool: MarketPool): string | null {
  if (pool.liquidityUsd !== null && compareDecimals(pool.liquidityUsd, LOW_LIQUIDITY_USD) < 0) {
    return "Liquidity is below $10,000";
  }
  if (pool.ageSeconds !== null && pool.ageSeconds < FRESH_POOL_SECONDS) return "Pool is less than 24 hours old";
  return null;
}

export function mapDiscoverPools(raw: unknown, now: number): MarketDiscoverPool[] {
  const response = object(raw);
  if (!Array.isArray(response?.data)) throw new MarketError("upstream");
  const metadata = includedSolanaTokens(response.included);
  const pools = new Map<string, MarketDiscoverPool>();

  for (const item of response.data.slice(0, MAX_DISCOVER_POOLS)) {
    const pool = object(item);
    const attrs = object(pool?.attributes);
    const summary = mapPool(pool, now);
    if (!pool || !attrs || !summary || pools.has(summary.address)) continue;
    const network = object(relationship(pool, "network"))?.id;
    if (network !== undefined && network !== "solana") continue;
    const address = solanaResourceAddress(object(relationship(pool, "base_token")), "token");
    if (!address) continue;

    const meta = metadata.get(address);
    pools.set(summary.address, {
      ...summary,
      baseToken: {
        address,
        name: label(meta?.name),
        symbol: label(meta?.symbol) ?? summary.name?.split(" / ")[0] ?? null,
        imageUrl: imageUrl(meta?.image_url),
        coingeckoId: label(meta?.coingecko_coin_id),
      },
      priceUsd: decimal(attrs.base_token_price_usd),
      change24hPct: decimal(object(attrs.price_change_percentage)?.h24, true),
      volume24hUsd: decimal(object(attrs.volume_usd)?.h24),
      safetyHint: poolSafetyHint(summary),
    });
  }
  return [...pools.values()];
}

export function mapSearch(raw: unknown): MarketSearchResult[] {
  const response = object(raw);
  if (!Array.isArray(response?.data)) throw new MarketError("upstream");
  const metadata = includedSolanaTokens(response.included);

  const byMint = new Map<string, MarketSearchResult>();
  for (const item of response.data.slice(0, MAX_SEARCH_POOLS)) {
    const pool = object(item);
    const poolAddress = solanaResourceAddress(pool, "pool");
    const attrs = object(pool?.attributes);
    if (!pool || !poolAddress || attrs?.address !== poolAddress) continue;
    const address = solanaResourceAddress(object(relationship(pool, "base_token")), "token");
    if (!address) continue;
    const liquidityUsd = decimal(attrs.reserve_in_usd);
    const existing = byMint.get(address);
    if (existing && compareDecimals(liquidityUsd, existing.liquidityUsd) <= 0) continue;

    const meta = metadata.get(address);
    // A response without included metadata still names the base symbol in the pair.
    const pair = label(attrs.name);
    const pairSymbol = pair?.split(" / ")[0] ?? null;
    byMint.set(address, {
      address,
      name: label(meta?.name),
      symbol: label(meta?.symbol) ?? pairSymbol,
      imageUrl: imageUrl(meta?.image_url),
      coingeckoId: label(meta?.coingecko_coin_id),
      priceUsd: decimal(attrs.base_token_price_usd),
      liquidityUsd,
      poolAddress,
    });
  }

  return [...byMint.values()].sort((a, b) => compareDecimals(b.liquidityUsd, a.liquidityUsd));
}

export function mapExactToken(raw: unknown, address: string): MarketSearchResult | null {
  if (object(raw)?.data === null) return null;
  const { token, attrs } = tokenResource(raw, address);
  const pool = topPool(raw, token);
  const poolAddress = solanaResourceAddress(pool, "pool");
  const poolAttrs = object(pool?.attributes);
  const matchedPool = poolAddress !== null && poolAttrs?.address === poolAddress;
  return {
    address,
    name: label(attrs.name),
    symbol: label(attrs.symbol),
    imageUrl: imageUrl(attrs.image_url),
    coingeckoId: label(attrs.coingecko_coin_id),
    priceUsd: decimal(attrs.price_usd),
    liquidityUsd: matchedPool ? decimal(poolAttrs.reserve_in_usd) : null,
    poolAddress: matchedPool ? poolAddress : null,
  };
}
