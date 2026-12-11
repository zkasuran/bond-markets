import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { aboveJup, recordedFeed } from "../../test/helpers/alerts.js";
import { COINGECKO_MINTS, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { AlertEngine } from "./engine.js";
import { MINUTE } from "./rules.js";
import type { AlertState } from "./store.js";

const { jup } = COINGECKO_MINTS;
async function setup(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "bond-alerts-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const feed = recordedFeed();
  const options = { dataDir, now: feed.now, prices: feed.market.prices };
  return { feed, options, engine: new AlertEngine(options) };
}

test("level crossings are edge triggered across cooldown, equal prices and process restarts", async (t) => {
  const { feed, options } = await setup(t);
  const delivered: string[] = [];
  const reopen = () => new AlertEngine({ ...options, publish: (_room, node) => { delivered.push(node.id); } });
  let engine = reopen();
  const precise = { ...aboveJup, threshold: feed.high.slice(0, -1) + "1" }; // One final decimal place below the recorded quote.
  await engine.create("owner", precise);
  await engine.create("owner", { ...aboveJup, kind: "price_below", threshold: feed.high });
  await engine.evaluate();
  assert.deepEqual(delivered, [], "first observation establishes both levels");
  const tick = async (price: string, minutes = 1) => {
    feed.prices[jup] = price;
    feed.advance(minutes * MINUTE);
    await Promise.all([engine.evaluate(), engine.evaluate()]);
  };
  await tick(feed.high);
  assert.deepEqual(engine.inbox("owner", 0).entries.map((e) => e.node.payload.kind), ["price_above"]);
  const first = engine.inbox("owner", 0);
  engine = reopen();
  await tick(feed.high);
  assert.deepEqual(engine.inbox("owner", 0), first);
  await tick(precise.threshold); // Equality resets above. The move below the second level fires.
  await tick(feed.high); // Above crosses during its cooldown.
  await tick(feed.high, 30); // Still above after cooldown. No delayed duplicate.
  assert.equal(delivered.length, 2);
  engine = reopen();
  await tick(feed.low);
  await tick(feed.high);
  const events = engine.inbox("owner", first.nextSince).entries;
  assert.deepEqual(events.map((e) => e.node.payload.kind), ["price_below", "price_below", "price_above"]);
  assert.equal(delivered.length, 4);
  assert.equal(new Set(delivered).size, 4);
  assert.equal(feed.fake.calls.length, 8, "two rules and concurrent timer ticks still read each quote once");
});

test("a move compares any recorded close inside its own window after a restart", async (t) => {
  const { options, feed } = await setup(t);
  const rows = (readCoingeckoFixture("token_ohlcv_minute_jup") as { data: { attributes: { ohlcv_list: number[][] } } }).data.attributes.ohlcv_list;
  const [peak, middle, low] = [3, 2, 4].map((i) => String(rows[i][4]));
  let engine = new AlertEngine(options);
  for (const windowMinutes of [1, 2]) await engine.create("device", { ...aboveJup, kind: "move_pct", threshold: "0.6", windowMinutes });
  for (const price of [peak, middle]) {
    feed.prices[jup] = price;
    await engine.evaluate();
    feed.advance(MINUTE);
  }
  engine = new AlertEngine(options);
  feed.prices[jup] = low;
  await engine.evaluate();
  let page = engine.inbox("device", 0);
  assert.deepEqual(page.entries.map((e) => [e.node.payload.windowMinutes, e.node.payload.referenceUsd]), [[2, peak]]);
  feed.advance(MINUTE);
  feed.prices[jup] = peak;
  await engine.evaluate();
  page = engine.inbox("device", page.nextSince);
  assert.deepEqual(page.entries.map((e) => [e.node.payload.windowMinutes, e.node.payload.referenceUsd]), [[1, low]]);
  assert.equal(feed.fake.calls.length, 4);
});

test("unknown liquidity, a missing token and a stale fallback cannot fire or rearm a drop", async (t) => {
  const { engine, feed } = await setup(t);
  await engine.create("device", { ...aboveJup, kind: "liquidity_drop_pct", threshold: "100" });
  const opening = feed.liquidity[jup];
  await engine.evaluate();
  feed.advance(MINUTE);
  feed.liquidity[jup] = null;
  await engine.evaluate();
  feed.advance(MINUTE);
  delete feed.prices[jup];
  await engine.evaluate();
  assert.equal(engine.inbox("device", 0).entries.length, 0);
  feed.advance(MINUTE);
  feed.liquidity[jup] = "0";
  feed.prices[jup] = feed.high;
  feed.fake.failNext(429, { headers: { "retry-after": "60" } });
  await engine.evaluate();
  assert.equal(engine.inbox("device", 0).entries.length, 0);
  feed.advance(MINUTE);
  await engine.evaluate();
  const first = engine.inbox("device", 0);
  assert.deepEqual(first.entries.map((e) => [e.node.payload.liquidityUsd, e.node.payload.referenceUsd]), [["0", opening]]);
  feed.advance(MINUTE);
  feed.liquidity[jup] = null;
  await engine.evaluate();
  feed.advance(31 * MINUTE);
  feed.liquidity[jup] = "0";
  await engine.evaluate();
  assert.deepEqual(engine.inbox("device", first.nextSince).entries, []);
});

test("shared mints use the minimum batches and one failed batch leaves the others running", async (t) => {
  const { options, feed } = await setup(t);
  const groups: string[][] = [];
  const errors: unknown[] = [];
  const engine = new AlertEngine({ ...options, onError: (e) => errors.push(e), prices: async (tokens) => {
    groups.push([...tokens]);
    if (groups.length === 1) throw new Error("fixture batch unavailable");
    return feed.market.prices(tokens);
  } });
  const mints = Array.from({ length: 30 }, (_, i) => new PublicKey(i + 1).toBase58());
  for (const token of [...mints, jup, jup]) await engine.create("owner", { ...aboveJup, token });
  await engine.evaluate();
  assert.deepEqual(groups.map((g) => g.length), [30, 1]);
  assert.equal(new Set(groups.flat()).size, 31);
  assert.equal(errors.length, 1);
  feed.advance(MINUTE);
  feed.prices[jup] = feed.high;
  await engine.evaluate();
  assert.equal(engine.inbox("owner", 0).entries.length, 2, "both rules for JUP in the healthy batch stayed armed");
  assert.equal(feed.fake.calls.length, 3);
});

test("the 50 device slots and the 2000 total slots serialize simultaneous creates", async (t) => {
  const { engine, options } = await setup(t);
  const writes = await Promise.allSettled(Array.from({ length: 51 }, () => engine.create("owner", aboveJup)));
  const failures = writes.filter((w) => w.status === "rejected");
  assert.deepEqual(failures.map((w) => w.reason.statusCode), [429]);
  assert.equal(engine.list("owner", "crew").length, 50);
  // Populate an existing installation up to its final slot without issuing 1999 disk writes in this test.
  const file = join(options.dataDir, "alerts.json");
  const state: AlertState = JSON.parse(await readFile(file, "utf8"));
  const seed = state.rules[0];
  state.rules = Array.from({ length: 1999 }, (_, i) => ({ ...seed, owner: `device${Math.floor(i / 50)}`, rule: { ...seed.rule, id: `rule${i}` } }));
  await writeFile(file, JSON.stringify(state));
  const full = new AlertEngine(options);
  const lastSlot = await Promise.allSettled([full.create("last", aboveJup), full.create("other", aboveJup)]);
  assert.equal(lastSlot[0].status, "fulfilled");
  assert.equal(lastSlot[1].status === "rejected" && lastSlot[1].reason.statusCode, 429);
  const reopened = new AlertEngine(options);
  await assert.rejects(reopened.create("other", aboveJup), { statusCode: 429 });
  await reopened.remove("last", reopened.list("last", "crew")[0].id);
  await reopened.create("other", aboveJup);
});

test("a failed commit publishes nothing and a retry after commit replays the same receipt", async (t) => {
  const { options, feed } = await setup(t);
  const engine = new AlertEngine({ ...options, publish: () => { throw new Error("stopped before broadcast"); } });
  await engine.create("owner", aboveJup);
  await engine.join("crew", "offline");
  await engine.evaluate();
  feed.advance(MINUTE);
  feed.prices[jup] = feed.high;
  const saved = `${options.dataDir}/saved`;
  const file = join(options.dataDir, "alerts.json");
  await rename(file, saved);
  await mkdir(file); // The snapshot cannot be renamed over a directory.
  await assert.rejects(engine.evaluate(), /EISDIR|ENOTEMPTY/);
  assert.deepEqual(engine.inbox("owner", 0).entries, []);
  await rm(file, { recursive: true });
  await rename(saved, file);
  await assert.rejects(engine.evaluate(), /stopped before broadcast/);
  const restart = new AlertEngine(options);
  const page = restart.inbox("offline", 0);
  assert.equal(page.entries.length, 1);
  assert.deepEqual(restart.roomNodes("crew", 0), [page.entries[0].node]);
  await restart.evaluate();
  feed.advance(31 * MINUTE);
  await restart.evaluate();
  assert.deepEqual(restart.inbox("owner", 0), page);
});

test("a delayed price read cannot fire a deleted rule", async (t) => {
  const { options, feed } = await setup(t);
  const release = Promise.withResolvers<void>();
  let hold = false;
  const engine = new AlertEngine({ ...options, prices: async (mints) => {
    if (hold) await release.promise;
    return feed.market.prices(mints);
  } });
  const rule = await engine.create("device", aboveJup);
  await engine.evaluate();
  hold = true;
  feed.advance(MINUTE);
  feed.prices[jup] = feed.high;
  const pending = engine.evaluate();
  await engine.remove("device", rule.id);
  release.resolve();
  await pending;
  assert.deepEqual(engine.inbox("device", 0).entries, []);
  assert.deepEqual(new AlertEngine(options).list("device", "crew"), []);
});

test("the configurable timer coalesces ticks and stops on shutdown", async (t) => {
  const { options, feed } = await setup(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  let reads = 0;
  const engine = new AlertEngine({ ...options, intervalMs: 30_000, prices: (tokens) => { reads++; return feed.market.prices(tokens); } });
  await engine.create("device", aboveJup);
  engine.start();
  engine.start();
  t.mock.timers.tick(29_999);
  assert.equal(reads, 0);
  t.mock.timers.tick(1);
  assert.equal(reads, 1);
  await engine.evaluate();
  feed.advance(MINUTE);
  feed.prices[jup] = feed.high;
  t.mock.timers.tick(30_000);
  await engine.stop();
  assert.equal(engine.inbox("device", 0).entries.length, 1);
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(reads, 2);
});
