import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { aboveJup, recordedFeed } from "../../test/helpers/alerts.js";
import { callsHarness } from "../../test/helpers/call-contracts.js";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { base58Encode } from "../agent/skills.js";
import { CallStore } from "../calls/store.js";
import { CoingeckoClient, MarketError } from "../market/client.js";
import { createMarketService } from "../market/service.js";
import type { RoomNode } from "./delivery.js";
import { AlertEngine } from "./engine.js";
import { MINUTE } from "./rules.js";
import { SCOUT_DAILY_POSTS } from "./scout.js";

async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "bond-scout-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("the timer settles a verified call without a reader and recovers the same result across both delivery crash windows", async (t) => {
  const dataDir = await directory(t);
  const [, anchor] = JSON.parse(await readFile(new URL("../../test/fixtures/call-anchors.json", import.meta.url), "utf8"));
  const due = anchor.blockTime + 86_400;
  let clock = due * 1_000 - 1;
  const now = () => clock;
  const fake = createFakeCoingecko();
  const market = createMarketService({ now, client: new CoingeckoClient({ apiKey: randomUUID(), fetch: fake.fetch }) });
  const { app, rpc, post } = await callsHarness(dataDir, { now, market });
  t.after(() => app.close());
  rpc.records.set(anchor.signature, anchor);
  const verified = await post({ call: anchor.call, signature: anchor.signature, cluster: "devnet" });
  assert.equal(verified.statusCode, 200, verified.payload);
  const times: unknown[] = [];
  const options = { dataDir, now, prices: market.prices, priceAt: (token: unknown, time: unknown) => {
    times.push(time); return market.priceAt(token, time);
  } };
  const room = anchor.call.room;
  const live: RoomNode[] = [];
  const engine = new AlertEngine({ ...options, publish: (_room, node) => { live.push(node); } });
  await engine.evaluate();
  assert.deepEqual(times, []);
  clock++;
  await engine.evaluate(); // The horizon candle hasn't closed yet.
  assert.deepEqual(times, [due]);
  assert.deepEqual(engine.roomNodes(room, 0), []);
  clock += 15 * MINUTE;
  const file = join(dataDir, "alerts.json");
  await mkdir(file); // Simulate a failed receipt commit after the independent call log settled.
  await assert.rejects(engine.evaluate(), /EISDIR|ENOTEMPTY/);
  const [settled] = new CallStore(dataDir).list(room);
  assert.equal(settled.exit?.priceUsd, "0.19151507483489524");
  assert.equal(settled.settledAt, clock);
  assert.deepEqual(live, []);
  await rm(file, { recursive: true });
  const crash = new AlertEngine({ ...options, publish: () => { throw new Error("stopped before socket send"); } });
  await assert.rejects(crash.evaluate(), /stopped before socket send/);
  const restarted = new AlertEngine({ ...options, publish: (_room, node) => { live.push(node); } });
  await Promise.all([restarted.evaluate(), restarted.evaluate()]);
  const replay = restarted.roomNodes(room, 0);
  assert.equal(replay.length, 1);
  const [note] = replay;
  assert.ok(note.type === "text");
  assert.equal(note.author.displayName, "Scout");
  assert.equal(note.author.kind, "agent");
  assert.equal(note.payload.resolution.signature, anchor.signature);
  assert.equal(note.payload.resolution.entry.priceUsd, verified.json().entry.priceUsd);
  assert.equal(note.payload.resolution.returnPct, "4.66581171");
  assert.equal(note.payload.body, "J6VFY…zvRa's JUP down call: +4.67% in 24h, won.");
  assert.deepEqual(restarted.roomNodes(room, note.lamport), []);
  assert.deepEqual(restarted.roomNodes("other", 0), []);
  assert.deepEqual(times, [due, due], "both crash recoveries use the persisted exit candle");
  assert.deepEqual(live, [], "the committed note is replayable without emitting a second event");
});

test("a token read that keeps failing does not starve other weekly calls", async (t) => {
  const dataDir = await directory(t);
  const store = new CallStore(dataDir);
  const receipt = JSON.parse(await readFile(new URL("../../test/contracts/calls-verify.json", import.meta.url), "utf8"));
  for (const [token, priceUsd] of [[COINGECKO_MINTS.bonk, "1"], [COINGECKO_MINTS.jup, "2"], [COINGECKO_MINTS.skr, "1"]]) {
    store.put({ ...receipt, call: { ...receipt.call, token, direction: "up", horizon: "7d" }, entry: { ...receipt.entry, priceUsd },
      signature: base58Encode(randomBytes(64)), exit: null });
  }
  const due = receipt.blockTime + 7 * 86_400;
  let clock = due * 1_000 - 1;
  const reads: unknown[] = [];
  const engine = new AlertEngine({ dataDir, now: () => clock, priceAt: async (token, at) => {
    assert.equal(at, due);
    reads.push(token);
    if (token === COINGECKO_MINTS.bonk) throw new MarketError("upstream");
    return { ...receipt.entry, at: new Date(due * 1_000).toISOString(), priceUsd: "1" };
  } });
  await engine.evaluate();
  assert.deepEqual(reads, []);
  clock++;
  await engine.evaluate();
  assert.deepEqual(engine.roomNodes(receipt.call.room, 0), []);
  clock += MINUTE;
  await engine.evaluate();
  const results = engine.roomNodes(receipt.call.room, 0).flatMap((n) => n.type === "text" ? [n.payload.body] : []).sort();
  assert.equal(results.length, 2);
  assert.match(results[0], /JUP up call: -50% in 7d, lost/);
  assert.match(results[1], /SKR up call: \+0% in 7d, flat/);
});

test("a shared threshold fires strictly above the boundary with signed chart samples and rearms after restart", async (t) => {
  const dataDir = await directory(t);
  const feed = recordedFeed();
  const { token, room } = aboveJup;
  const options = { dataDir, now: feed.now, prices: feed.market.prices };
  let engine = new AlertEngine(options);
  const setting = { token, threshold: "5", windowMinutes: 3 };
  await engine.setRoomMove("one", room, setting);
  await engine.setRoomMove("one", "quiet", { ...setting, threshold: "20" });
  feed.prices[token] = "0.000001";
  await engine.evaluate();
  async function tick(price: string, minutes = 1) {
    feed.advance(minutes * MINUTE);
    feed.prices[token] = price;
    await Promise.all([engine.evaluate(), engine.evaluate()]);
  }
  await tick("0.00000105");
  assert.deepEqual(engine.roomNodes(room, 0), [], "exactly five percent is not more than five percent");
  await Promise.all([engine.setRoomMove("two", room, { ...setting, threshold: "05.00" }), engine.setRoomMove("one", room, setting)]);
  engine = new AlertEngine(options);
  const high = "0.000001050000000000000000001";
  await tick(high);
  const [first] = engine.roomNodes(room, 0);
  assert.ok(first.type === "token_card");
  assert.equal(first.payload.snapshotPriceUsd, high);
  assert.equal(first.payload.move.referenceUsd, "0.000001");
  assert.deepEqual(first.payload.snapshotSpark, ["0.000001", "0.00000105", high]);
  assert.equal(first.payload.body, "JUP moved +5% within 3 min.");
  assert.equal(first.payload.attribution.text, "Powered by Coingecko API");
  engine = new AlertEngine(options);
  await tick(high);
  assert.deepEqual(engine.roomNodes(room, 0), [first]);
  assert.deepEqual(engine.roomNodes("quiet", 0), []);
  await tick(high, 31);
  await tick("0.00000099");
  const [second] = engine.roomNodes(room, first.lamport);
  assert.ok(second.type === "token_card");
  assert.match(second.payload.body, /JUP moved -/);
  assert.deepEqual(second.payload.snapshotSpark, [high, "0.00000099"]);
  assert.equal(engine.inbox("one", 0).entries.length, 0, "room notes do not interrupt phones");
  assert.equal(feed.fake.calls.length, 6, "all rooms and overlapping ticks share the same price reads");
});

test("calls and moves share six slots per room per UTC day across a restart and replay eviction", async (t) => {
  const dataDir = await directory(t);
  const feed = recordedFeed();
  const options = { dataDir, now: feed.now, prices: feed.market.prices };
  let engine = new AlertEngine(options);
  const room = "__proto__";
  const token = aboveJup.token;
  await engine.setRoomMove("owner", room, { token, threshold: "1" });
  feed.prices[token] = "100";
  await engine.evaluate();
  feed.prices[token] = "103";
  feed.advance(MINUTE);
  await engine.evaluate();
  assert.equal(engine.roomNodes(room, 0).length, 1);
  const store = new CallStore(dataDir);
  const { calls: [, settled] } = JSON.parse(await readFile(new URL("../../test/contracts/calls.json", import.meta.url), "utf8"));
  const total = SCOUT_DAILY_POSTS + 2;
  for (const r of [...Array<string>(total).fill(room), "second-room"]) {
    const row = store.put({ ...settled, call: { ...settled.call, room: r }, signature: base58Encode(randomBytes(64)) });
    store.settleOne(r, row.signature, settled.exit); // The leaderboard already performed these settlements.
  }
  await engine.evaluate();
  const notes = engine.roomNodes(room, 0);
  assert.equal(notes.length, SCOUT_DAILY_POSTS);
  assert.equal(notes.filter((n) => n.type === "text").length, SCOUT_DAILY_POSTS - 1);
  assert.equal(engine.roomNodes("second-room", 0).length, 1);

  // The bounded replay can evict a receipt while its call or today's budget is still live.
  const file = join(dataDir, "alerts.json");
  const snapshot = JSON.parse(await readFile(file, "utf8"));
  snapshot.scout.posts = [];
  await writeFile(file, JSON.stringify(snapshot));
  engine = new AlertEngine(options);
  await engine.evaluate();
  feed.advance(31 * MINUTE);
  await engine.evaluate();
  feed.advance(MINUTE);
  feed.prices[token] = "90";
  await engine.evaluate();
  assert.deepEqual(engine.roomNodes(room, 0), [], "neither a later crossing nor an unannounced call bypasses today's budget");
  feed.advance(Date.parse("2026-12-12T00:00:00Z") - feed.now());
  await engine.evaluate();
  const tomorrow = engine.roomNodes(room, 0);
  assert.equal(tomorrow.length, 3);
  assert.ok(tomorrow.every((n) => n.type === "text"));
  const signatures = [...notes, ...tomorrow].flatMap((n) => n.type === "text" ? [n.payload.resolution.signature] : []);
  assert.equal(new Set(signatures).size, total);
  await new AlertEngine(options).evaluate();
  assert.deepEqual(new AlertEngine(options).roomNodes(room, 0), tomorrow);
});

test("legacy alerts survive upgrade and room changes respect access even during a pending read", async (t) => {
  const dataDir = await directory(t);
  const feed = recordedFeed();
  const options = { dataDir, now: feed.now, prices: feed.market.prices };
  const { token, room } = aboveJup;
  const original = await new AlertEngine(options).create("owner", aboveJup);
  const file = join(dataDir, "alerts.json");
  const legacy = JSON.parse(await readFile(file, "utf8"));
  delete legacy.scout;
  await writeFile(file, JSON.stringify(legacy));
  const hold = Promise.withResolvers<void>();
  let wait = false;
  const engine = new AlertEngine({ ...options, prices: async (mints) => {
    if (wait) await hold.promise;
    return feed.market.prices(mints);
  } });
  assert.deepEqual(engine.list("owner", room), [original]);
  engine.setRoomAccess((_room, did) => did === "owner");
  const rule = { token, threshold: "1" };
  await assert.rejects(engine.setRoomMove("other", room, rule), { statusCode: 403 });
  await engine.setRoomMove("owner", room, rule);
  await engine.evaluate();
  feed.prices[token] = "1";
  feed.advance(MINUTE);
  wait = true;
  const pending = engine.evaluate();
  await assert.rejects(engine.setRoomMove("other", room, { token, threshold: null }), { statusCode: 403 });
  await engine.setRoomMove("owner", room, { token, threshold: null });
  hold.resolve();
  await pending;
  const [alert] = engine.roomNodes(room, 0);
  assert.ok(alert.type === "alert");
  assert.equal(alert.payload.ruleId, original.id);
  assert.deepEqual(new AlertEngine(options).roomNodes(room, 0), [alert]);
});
