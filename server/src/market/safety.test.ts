import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSafety, type SafetyFacts } from "./safety.js";

function completeFacts(): SafetyFacts {
  return {
    honeypot: false,
    freezeAuthority: false,
    mintAuthority: false,
    gtScore: 80,
    gtScoreDetails: { pool: 80, transaction: 80, creation: 80, info: 80, holders: 80 },
    holderCount: 500,
    topHolderPct: "24.8",
    topTenHoldersPct: "50",
    developerHoldingPct: "0",
    marketCapUsd: "2000000",
    fdvUsd: "3000000",
    topPool: {
      address: "pool",
      name: null,
      dex: null,
      createdAt: null,
      ageSeconds: 129_600,
      liquidityUsd: "80000",
      trades1h: { buys: 10, sells: 15 },
      trades24h: { buys: 40, sells: 45 },
    },
    launchpad: null,
  };
}

function reason(facts: SafetyFacts, code: string) {
  return evaluateSafety(facts).reasons.find((entry) => entry.code === code);
}

test("a complete scan without warnings is ok and explains measured holdings", () => {
  const facts = completeFacts();
  assert.equal(evaluateSafety(facts).verdict, "ok");
  assert.match(reason(facts, "top_holder")!.text, /24\.8% of the supply/);
  assert.equal(reason(facts, "developer_holding")?.value, "0");
  assert.equal(reason(facts, "launchpad"), undefined);
});

for (const [field, code] of [["honeypot", "honeypot"], ["freezeAuthority", "freeze_authority"]] as const) {
  test(`${code} is danger only when known to be enabled`, () => {
    const facts = completeFacts();
    for (const [value, level] of [[false, "ok"], [null, "unknown"], [true, "danger"]] as const) {
      facts[field] = value;
      assert.equal(reason(facts, code)?.level, level);
      assert.equal(reason(facts, code)?.value, value);
      assert.equal(evaluateSafety(facts).verdict, level);
    }
  });
}

test("mint authority uses the $1 million cutoff and labels the valuation used", () => {
  const facts = completeFacts();
  facts.mintAuthority = true;
  for (const [cap, level] of [
    ["999999.999999999999999", "danger"], ["1000000.00", "caution"], ["1000000.01", "caution"],
  ] as const) {
    facts.marketCapUsd = cap;
    assert.equal(reason(facts, "mint_authority")?.level, level);
  }
  facts.fdvUsd = "900000";
  assert.equal(reason(facts, "mint_authority")?.level, "caution", "market cap takes priority");
  facts.marketCapUsd = null;
  assert.equal(reason(facts, "mint_authority")?.level, "danger");
  assert.match(reason(facts, "mint_authority")!.text, /fully diluted value is \$900,000/);
  facts.fdvUsd = null;
  assert.equal(reason(facts, "mint_authority")?.level, "caution");
  assert.match(reason(facts, "mint_authority")!.text, /valuation is unknown/);
  facts.mintAuthority = null;
  assert.equal(reason(facts, "mint_authority")?.level, "unknown");
  facts.mintAuthority = false;
  assert.equal(reason(facts, "mint_authority")?.level, "ok");
});

for (const [field, code, threshold] of [
  ["topHolderPct", "top_holder", "30"],
  ["topTenHoldersPct", "top_ten_holders", "60"],
  ["developerHoldingPct", "developer_holding", "5"],
] as const) {
  test(`${code} cautions strictly above ${threshold}%`, () => {
    const facts = completeFacts();
    for (const [value, level] of [
      [null, "unknown"], ["0", "ok"], [`${threshold}.0000`, "ok"], [`${threshold}.0001`, "caution"],
    ] as const) {
      facts[field] = value;
      assert.equal(reason(facts, code)?.level, level);
      assert.equal(reason(facts, code)?.value, value);
    }
  });
}

test("liquidity cautions strictly below $50,000", () => {
  const facts = completeFacts();
  for (const [value, level] of [
    [null, "unknown"], ["0", "caution"], ["49999.999999999999999", "caution"], ["50000.00", "ok"], ["50000.01", "ok"],
  ] as const) {
    facts.topPool!.liquidityUsd = value;
    assert.equal(reason(facts, "liquidity")?.level, level);
  }
});

test("pool age cautions strictly below 24 hours", () => {
  const facts = completeFacts();
  for (const [value, level] of [[null, "unknown"], [0, "caution"], [86_399, "caution"], [86_400, "ok"], [86_401, "ok"]] as const) {
    facts.topPool!.ageSeconds = value;
    assert.equal(reason(facts, "pool_age")?.level, level);
  }
});

test("only the reported completed flag settles launchpad graduation", () => {
  const facts = completeFacts();
  for (const [completed, graduationPct, level] of [
    [null, 99, "unknown"], [false, 0, "caution"], [false, 100, "caution"], [true, 100, "ok"],
  ] as const) {
    facts.launchpad = { completed, graduationPct };
    assert.equal(reason(facts, "launchpad")?.level, level);
  }
  facts.launchpad = { completed: false, graduationPct: null };
  assert.match(reason(facts, "launchpad")!.text, /progress is unknown/);
});

test("hourly selling pressure cautions strictly above two sells per buy", () => {
  const facts = completeFacts();
  for (const [buys, sells, level] of [[0, 0, "ok"], [0, 1, "caution"], [10, 19, "ok"], [10, 20, "ok"], [10, 21, "caution"]] as const) {
    facts.topPool!.trades1h = { buys, sells };
    assert.equal(reason(facts, "sell_pressure_1h")?.level, level);
  }
  facts.topPool!.trades1h = null;
  assert.equal(reason(facts, "sell_pressure_1h")?.level, "unknown");
});

test("known GT score, holder count and 24 hour counts are context with no risk threshold", () => {
  const facts = completeFacts();
  facts.gtScore = 0;
  facts.holderCount = 0;
  facts.topPool!.trades24h = { buys: 0, sells: 20 };
  assert.equal(evaluateSafety(facts).verdict, "ok");
  facts.gtScoreDetails.pool = null;
  assert.equal(reason(facts, "gt_score")?.level, "unknown");
  assert.equal(reason(facts, "gt_score")?.value, 0);
  facts.gtScore = null;
  facts.holderCount = null;
  facts.topPool!.trades24h = null;
  const { verdict, reasons } = evaluateSafety(facts);
  assert.equal(verdict, "unknown");
  assert.deepEqual(reasons.filter((entry) => entry.level === "unknown").map(({ code }) => code), [
    "trade_counts_24h", "gt_score", "holder_count",
  ]);
});

test("measured risks take priority when some fields are unknown", () => {
  const facts = completeFacts();
  facts.topHolderPct = "35";
  facts.honeypot = null;
  assert.equal(evaluateSafety(facts).verdict, "caution");
  facts.freezeAuthority = true;
  const report = evaluateSafety(facts);
  assert.equal(report.verdict, "danger");
  assert.deepEqual(report.reasons.slice(0, 3).map(({ code, level }) => [code, level]), [
    ["freeze_authority", "danger"], ["top_holder", "caution"], ["honeypot", "unknown"],
  ]);
});
