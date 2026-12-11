import { compareDecimals } from "./shape.js";
import type { MarketPool, MarketResponse } from "./types.js";

const SMALL_TOKEN_USD = "1000000";
const LOW_LIQUIDITY_USD = "50000";
const YOUNG_POOL_SECONDS = 24 * 60 * 60;
const SELL_TO_BUY_LIMIT = 2;

export interface TradeCounts {
  buys: number;
  sells: number;
}

interface LaunchpadStatus {
  completed: boolean | null;
  graduationPct: number | null;
}

export interface SafetyFacts {
  honeypot: boolean | null;
  freezeAuthority: boolean | null;
  mintAuthority: boolean | null;
  gtScore: number | null;
  gtScoreDetails: {
    pool: number | null;
    transaction: number | null;
    creation: number | null;
    info: number | null;
    holders: number | null;
  };
  holderCount: number | null;
  topHolderPct: string | null;
  topTenHoldersPct: string | null;
  developerHoldingPct: string | null;
  marketCapUsd: string | null;
  fdvUsd: string | null;
  topPool: (MarketPool & { trades1h: TradeCounts | null; trades24h: TradeCounts | null }) | null;
  launchpad: LaunchpadStatus | null;
}

type SafetyLevel = "ok" | "caution" | "danger" | "unknown";
type KnownValue = boolean | string | number | TradeCounts | LaunchpadStatus;

export interface SafetyReason {
  code: string;
  level: SafetyLevel;
  text: string;
  value: KnownValue | null;
}

export interface MarketSafety {
  address: string;
  symbol: string | null;
  verdict: SafetyLevel;
  reasons: SafetyReason[];
  facts: SafetyFacts;
}

export type MarketSafetyResponse = MarketResponse<MarketSafety>;

type SafetyRule = (facts: SafetyFacts) => SafetyReason | null;
type Explanation = Pick<SafetyReason, "level" | "text">;

function rule<T extends KnownValue>(
  code: string,
  read: (facts: SafetyFacts) => T | null,
  unknownText: string,
  explain: (value: T, facts: SafetyFacts) => Explanation | null,
): SafetyRule {
  return (facts) => {
    const value = read(facts);
    if (value === null) return { code, level: "unknown", text: unknownText, value };
    const explanation = explain(value, facts);
    return explanation && { code, ...explanation, value };
  };
}

const formatCount = new Intl.NumberFormat("en-US");

function formatUsd(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const dollars = BigInt(whole);
  const cents = fraction.slice(0, 2).padEnd(2, "0");
  if (dollars === 0n && cents === "00" && /[1-9]/.test(fraction)) return "less than $0.01";
  return `$${formatCount.format(dollars)}${cents === "00" ? "" : `.${cents}`}`;
}

function formatPct(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const digits = fraction.replace(/0+$/, "");
  return `${Number(whole)}${digits ? `.${digits}` : ""}%`;
}

function formatAge(ageSeconds: number): string {
  const units = [["day", YOUNG_POOL_SECONDS], ["hour", 3600], ["minute", 60], ["second", 1]] as const;
  for (const [unit, seconds] of units) {
    const count = Math.floor(ageSeconds / seconds);
    if (count > 0) return `${formatCount.format(count)} ${unit}${count === 1 ? "" : "s"}`;
  }
  return "0 seconds";
}

function explainMint(enabled: boolean, facts: SafetyFacts): Explanation {
  if (!enabled) return { level: "ok", text: "Mint authority is off." };
  const valuation = facts.marketCapUsd ?? facts.fdvUsd;
  const risk = "The mint authority can create more tokens.";
  if (valuation === null) return { level: "caution", text: `${risk} Token valuation is unknown.` };
  const label = facts.marketCapUsd === null ? "fully diluted value" : "market cap";
  return {
    level: compareDecimals(valuation, SMALL_TOKEN_USD) < 0 ? "danger" : "caution",
    text: `${risk} The ${label} is ${formatUsd(valuation)}.`,
  };
}

const launchpadRule = rule("launchpad", (facts) => facts.launchpad, "Launchpad graduation status is unknown.",
  ({ completed, graduationPct }) => {
    const progress = graduationPct === null ? "Graduation progress is unknown." : `Reported progress is ${graduationPct}%.`;
    if (completed === null) return { level: "unknown", text: `Launchpad graduation status is unknown. ${progress}` };
    if (completed) return { level: "ok", text: "The token has finished its launch curve." };
    return { level: "caution", text: `The token is still on its launch curve. ${progress}` };
  });

// A rule reads one measurement, explains its meaning and chooses its severity.
const safetyRules: readonly SafetyRule[] = [
  rule("honeypot", (f) => f.honeypot, "CoinGecko has not determined whether this token can block selling.",
    (flag) => flag
      ? { level: "danger", text: "CoinGecko flags this token as a honeypot. It may prevent buyers from selling." }
      : { level: "ok", text: "CoinGecko reports no honeypot flag." }),
  rule("freeze_authority", (f) => f.freezeAuthority, "Freeze authority status is unknown.",
    (flag) => flag
      ? { level: "danger", text: "The freeze authority can lock token accounts and prevent transfers." }
      : { level: "ok", text: "Freeze authority is off." }),
  rule("mint_authority", (f) => f.mintAuthority, "Mint authority status is unknown.", explainMint),
  rule("top_holder", (f) => f.topHolderPct, "The largest wallet's share of the supply is unknown.",
    (pct) => ({
      level: compareDecimals(pct, "30") > 0 ? "caution" : "ok",
      text: `The largest wallet holds ${formatPct(pct)} of the supply.`,
    })),
  rule("top_ten_holders", (f) => f.topTenHoldersPct, "The top 10 wallets' share of the supply is unknown.",
    (pct) => ({
      level: compareDecimals(pct, "60") > 0 ? "caution" : "ok",
      text: `The top 10 wallets hold ${formatPct(pct)} of the supply.`,
    })),
  rule("developer_holding", (f) => f.developerHoldingPct, "The developer's share of the supply is unknown.",
    (pct) => ({
      level: compareDecimals(pct, "5") > 0 ? "caution" : "ok",
      text: `CoinGecko reports the developer holds ${formatPct(pct)} of the supply.`,
    })),
  rule("liquidity", (f) => f.topPool?.liquidityUsd ?? null, "The top pool's liquidity is unknown.",
    (usd) => ({
      level: compareDecimals(usd, LOW_LIQUIDITY_USD) < 0 ? "caution" : "ok",
      text: `The top pool has ${formatUsd(usd)} in liquidity.`,
    })),
  rule("pool_age", (f) => f.topPool?.ageSeconds ?? null, "The top pool's age is unknown.",
    (seconds) => ({
      level: seconds < YOUNG_POOL_SECONDS ? "caution" : "ok",
      text: `The top pool is ${formatAge(seconds)} old.`,
    })),
  (facts) => facts.launchpad === null ? null : launchpadRule(facts),
  rule("sell_pressure_1h", (f) => f.topPool?.trades1h ?? null, "Buy and sell counts in the top pool over the past hour are unknown.",
    ({ buys, sells }) => ({
      level: sells > SELL_TO_BUY_LIMIT * buys ? "caution" : "ok",
      text: `The top pool had ${formatCount.format(buys)} buys and ${formatCount.format(sells)} sells in the past hour.`,
    })),
  rule("trade_counts_24h", (f) => f.topPool?.trades24h ?? null, "Buy and sell counts in the top pool over the past 24 hours are unknown.",
    () => null),
  rule("gt_score", (f) => f.gtScore, "The GeckoTerminal score is unknown.",
    (_score, facts) => Object.values(facts.gtScoreDetails).includes(null)
      ? { level: "unknown", text: "Parts of the GeckoTerminal score are unknown." }
      : null),
  rule("holder_count", (f) => f.holderCount, "The number of wallets holding this token is unknown.", () => null),
];

const severity: Record<SafetyLevel, number> = { danger: 0, caution: 1, unknown: 2, ok: 3 };

export function evaluateSafety(facts: SafetyFacts): Pick<MarketSafety, "verdict" | "reasons"> {
  const reasons = safetyRules.map((check) => check(facts)).filter((reason) => reason !== null);
  reasons.sort((a, b) => severity[a.level] - severity[b.level]);
  return { verdict: reasons[0]?.level ?? "unknown", reasons };
}
