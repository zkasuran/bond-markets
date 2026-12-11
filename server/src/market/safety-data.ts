import { evaluateSafety, type MarketSafety, type SafetyFacts, type TradeCounts } from "./safety.js";
import {
  compareDecimals, decimal, isSolanaMint, label, mapPool, object, relationship, solanaResourceAddress,
  tokenResource, topPool, type JsonObject,
} from "./shape.js";

export const SAFETY_HOLDER_LIMIT = 10;

function flag(value: unknown): boolean | null {
  if (value === true || value === "yes") return true;
  if (value === false || value === "no") return false;
  return null;
}

function score(value: unknown): number | null {
  return typeof value === "number" && value >= 0 && value <= 100 ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function percentage(value: unknown): string | null {
  const pct = decimal(value);
  return compareDecimals(pct, "100") > 0 ? null : pct;
}

function largestHolderPct(raw: unknown, address: string): string | null {
  const data = object(object(raw)?.data);
  if (data?.id !== `solana_${address}` || data.type !== "top_holder") return null;
  const holders = object(data.attributes)?.holders;
  if (!Array.isArray(holders)) return null;
  const leaders = holders.slice(0, SAFETY_HOLDER_LIMIT).map(object).filter((holder) => holder?.rank === 1);
  const first = leaders[0];
  return leaders.length === 1 && isSolanaMint(first?.address) ? percentage(first?.percentage) : null;
}

function tradeCounts(raw: unknown, isBase: boolean): TradeCounts | null {
  const data = object(raw);
  const buys = count(data?.buys);
  const sells = count(data?.sells);
  if (buys === null || sells === null) return null;
  // Buying the base token sells the quote token in the same swap.
  return isBase ? { buys, sells } : { buys: sells, sells: buys };
}

function safetyPool(raw: unknown, token: JsonObject, address: string, now: number): SafetyFacts["topPool"] {
  const pool = topPool(raw, token);
  const mapped = mapPool(pool, now);
  if (!pool || !mapped) return null;
  const isBase = solanaResourceAddress(object(relationship(pool, "base_token")), "token") === address;
  const isQuote = solanaResourceAddress(object(relationship(pool, "quote_token")), "token") === address;
  if (isBase === isQuote) return null;
  if (mapped.createdAt !== null && Date.parse(mapped.createdAt) > now) {
    mapped.createdAt = null;
    mapped.ageSeconds = null;
  }
  const transactions = object(object(pool.attributes)?.transactions);
  return {
    ...mapped,
    trades1h: tradeCounts(transactions?.h1, isBase),
    trades24h: tradeCounts(transactions?.h24, isBase),
  };
}

export function mapSafety(raw: unknown, info: unknown, topHolders: unknown, address: string, now: number): MarketSafety {
  const { token, attrs } = tokenResource(raw, address);
  const infoResource = object(object(info)?.data);
  const infoAttrs = object(infoResource?.attributes);
  const meta = solanaResourceAddress(infoResource, "token") === address && infoAttrs?.address === address
    ? infoAttrs
    : undefined;
  const pool = safetyPool(raw, token, address, now);
  const infoLaunchpad = object(meta?.launchpad_details);
  const tokenLaunchpad = object(attrs.launchpad_details);
  const launchpadReported = attrs.launchpad_details != null || meta?.launchpad_details != null || pool?.dex === "pump-fun";
  const gt = object(meta?.gt_score_details);
  const holders = object(meta?.holders);
  const facts: SafetyFacts = {
    honeypot: flag(meta?.is_honeypot),
    freezeAuthority: flag(meta?.freeze_authority),
    mintAuthority: flag(meta?.mint_authority),
    gtScore: score(meta?.gt_score),
    gtScoreDetails: {
      pool: score(gt?.pool),
      transaction: score(gt?.transaction),
      creation: score(gt?.creation),
      info: score(gt?.info),
      holders: score(gt?.holders),
    },
    holderCount: count(holders?.count),
    topHolderPct: largestHolderPct(topHolders, address),
    topTenHoldersPct: percentage(object(holders?.distribution_percentage)?.top_10),
    developerHoldingPct: percentage(meta?.developer_holding_percentage),
    marketCapUsd: decimal(attrs.market_cap_usd),
    fdvUsd: decimal(attrs.fdv_usd),
    topPool: pool,
    launchpad: launchpadReported ? {
      completed: flag(infoLaunchpad?.completed) ?? flag(tokenLaunchpad?.completed),
      graduationPct: score(infoLaunchpad?.graduation_percentage) ?? score(tokenLaunchpad?.graduation_percentage),
    } : null,
  };
  return { address, symbol: label(attrs.symbol) ?? label(meta?.symbol), ...evaluateSafety(facts), facts };
}
