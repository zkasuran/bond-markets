import { isAddress } from "@solana/kit";
import type { CachedValue } from "./cache.js";
import { MarketError } from "./client.js";
import {
  MARKET_ATTRIBUTION,
  type MarketPool,
  type MarketPrice,
  type MarketResponse,
  type MarketSearchResult,
  type MarketToken,
} from "./types.js";

const SOLANA_PREFIX = "solana_";
const MAX_DECIMAL_LENGTH = 256;
const MAX_LABEL_LENGTH = 256;
const MAX_IMAGE_URL_LENGTH = 2_048;
const MAX_SEARCH_POOLS = 20;

export type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as JsonObject;
}

export function label(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH || /\p{Cc}/u.test(value)) return null;
  return value.trim() || null;
}

function imageUrl(value: unknown): string | null {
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
  const rawDate = label(attrs.pool_created_at);
  const createdMs = rawDate && /^\d{4}-\d{2}-\d{2}T/.test(rawDate) ? Date.parse(rawDate) : NaN;
  const createdAt = Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : null;
  return {
    address,
    name: label(attrs.name),
    dex: label(object(relationship(pool, "dex"))?.id),
    createdAt,
    ageSeconds: createdAt === null ? null : Math.max(0, Math.floor((now - createdMs) / 1_000)),
    liquidityUsd: decimal(attrs.reserve_in_usd),
  };
}

export function mapToken(raw: unknown, info: unknown, address: string, now: number): MarketToken {
  const { token, attrs } = tokenResource(raw, address);
  const meta = info === null || object(info)?.data === null ? undefined : tokenResource(info, address).attrs;
  const pool = topPool(raw, token);
  const mappedPool = mapPool(pool, now);
  const isBase = pool && solanaResourceAddress(object(relationship(pool, "base_token")), "token") === address;
  const poolAttrs = mappedPool && isBase ? object(pool.attributes) : undefined;
  const score = meta?.gt_score;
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

export function mapSearch(raw: unknown): MarketSearchResult[] {
  const response = object(raw);
  if (!Array.isArray(response?.data)) throw new MarketError("upstream");
  const metadata = new Map<string, JsonObject>();
  if (Array.isArray(response.included)) {
    for (const item of response.included) {
      const resource = object(item);
      const address = solanaResourceAddress(resource, "token");
      const attrs = object(resource?.attributes);
      if (address && attrs?.address === address) metadata.set(address, attrs);
    }
  }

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
