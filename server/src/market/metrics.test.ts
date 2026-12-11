import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MarketMetrics } from "./metrics.js";

test("UTC day and month counters roll independently and keep exact tenths", (t) => {
  let now = Date.parse("2026-12-30T23:59:59.999Z");
  const metrics = new MarketMetrics({ monthlyCredits: 10, now: () => now });
  t.after(() => metrics.close());
  assert.equal(metrics.snapshot().month.cacheHitRate, null);
  assert.ok(metrics.recordRestCall());
  metrics.recordCacheLookup(false);
  now++;
  metrics.recordCacheLookup(true);
  for (let i = 0; i < 13; i++) metrics.recordWebsocketMessage();
  const { day, month } = metrics.snapshot();
  assert.deepEqual(day, { period: "2026-12-31", restCalls: 0, websocketMessages: 13,
    cacheHits: 1, cacheMisses: 0, cacheHitRate: 1, estimatedCredits: 1.3 });
  assert.deepEqual(month, { period: "2026-12", restCalls: 1, websocketMessages: 13,
    cacheHits: 1, cacheMisses: 1, cacheHitRate: 0.5, estimatedCredits: 2.3 });
  now = Date.parse("2027-01-01T00:00:00Z");
  assert.equal(metrics.snapshot().month.estimatedCredits, 0);
  assert.equal(metrics.snapshot().day.cacheHitRate, null);
});

test("two connections and a restart share the same last optional credit", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "market-metrics-"));
  const options = { filename: join(dir, "usage.sqlite"), monthlyCredits: 3, now: () => 0 };
  try {
    const first = new MarketMetrics(options);
    const second = new MarketMetrics(options);
    try {
      assert.ok(first.recordRestCall(true));
      for (let i = 0; i < 7; i++) second.recordWebsocketMessage();
      assert.ok(first.canStartOptionalWork()); // 1.7 + 1 = the 2.7 credit ceiling.
      assert.ok(second.recordRestCall(true));
      assert.equal(first.recordRestCall(true), false);
      assert.ok(second.recordRestCall()); // A user read can exceed the plan estimate.
      assert.equal(first.snapshot().month.estimatedCredits, 3.7);
    } finally {
      second.close();
      first.close();
    }
    const reopened = new MarketMetrics(options);
    try {
      assert.equal(reopened.snapshot().budget.optionalPaused, true);
      assert.equal(reopened.canStartOptionalWork(), false);
      assert.equal(reopened.snapshot().day.restCalls, 3);
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a fractional balance cannot fund a REST call and a new month reopens optional work", (t) => {
  let now = Date.parse("2026-12-31T23:59:59.999Z");
  const metrics = new MarketMetrics({ monthlyCredits: 2, now: () => now });
  t.after(() => metrics.close());
  for (let i = 0; i < 9; i++) metrics.recordWebsocketMessage();
  assert.equal(metrics.canStartOptionalWork(), false); // Only 0.9 optional credits left.
  assert.equal(metrics.recordRestCall(true), false);
  assert.equal(metrics.snapshot().month.estimatedCredits, 0.9);
  now++;
  assert.ok(metrics.canStartOptionalWork());
  assert.ok(metrics.recordRestCall(true));
  assert.equal(metrics.snapshot().month.estimatedCredits, 1);
});

test("the operator can set a zero budget and an invalid limit never silently raises it", (t) => {
  const saved = process.env.COINGECKO_MONTHLY_CREDITS;
  t.after(() => {
    if (saved === undefined) delete process.env.COINGECKO_MONTHLY_CREDITS;
    else process.env.COINGECKO_MONTHLY_CREDITS = saved;
  });
  for (const invalid of ["NaN", "1e6", "-1", ".5", "9007199254740991"]) {
    process.env.COINGECKO_MONTHLY_CREDITS = invalid;
    assert.throws(() => new MarketMetrics(), /COINGECKO_MONTHLY_CREDITS/);
  }
  process.env.COINGECKO_MONTHLY_CREDITS = "0";
  const zero = new MarketMetrics();
  t.after(() => zero.close());
  assert.equal(zero.recordRestCall(true), false);
  assert.ok(zero.recordRestCall());
  delete process.env.COINGECKO_MONTHLY_CREDITS;
  const defaults = new MarketMetrics();
  t.after(() => defaults.close());
  assert.deepEqual(defaults.snapshot().budget, { monthlyCredits: 500_000, optionalCeilingCredits: 450_000, optionalPaused: false });
});
