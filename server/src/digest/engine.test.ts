import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { aboveJup, recordedFeed } from "../../test/helpers/alerts.js";
import { vector } from "../../test/helpers/call-contracts.js";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { base58Encode, didKeyToPublicKey, verifyEd25519 } from "../agent/skills.js";
import { AlertEngine } from "../alerts/engine.js";
import { CallStore } from "../calls/store.js";
import { CoingeckoClient, MarketError } from "../market/client.js";
import { MarketMetrics } from "../market/metrics.js";
import { createMarketService } from "../market/service.js";
import { RoomInvites } from "../rooms/invites.js";
import { roomNodeDigest, roomNodeId } from "../rooms/signed-node.js";
import { RoomDigests } from "./engine.js";
import { morningDate } from "./schedule.js";

const day = 86_400_000;
const noon = Date.parse("2026-12-11T12:30:00Z");
const open = Date.parse("2026-12-11T13:00:00Z");
const candle = 1796970120;
const room = "01KABCDEF0123456789ABCDEFG";
const chicago = "01KABCDEF0123456789ABCDEFX";
const { jup, bonk, skr } = COINGECKO_MINTS;

function temp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "bond-digest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function human() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const author = { kind: "human", did: `did:key:z${base58Encode(Buffer.concat([Buffer.from([0xed, 1]), raw]))}`, displayName: "Reader" } as const;
  return {
    did: author.did,
    watch(address: string, lamport: number, action = "add") {
      const node = { id: roomNodeId(noon, randomUUID()), roomId: room, parentId: null, lamport,
        createdAt: new Date(noon).toISOString(), type: "watch", payload: { action, address, ...(action === "add" ? { symbol: "JUP" } : {}) } };
      return { ...node, author, sig: { alg: "ed25519", canon: "jcs-v1", signer: author.did,
        sig: sign(null, roomNodeDigest(node, author), privateKey).toString("base64url") } };
    },
  };
}

function marketHarness(now: () => number, metrics?: MarketMetrics) {
  const fake = createFakeCoingecko();
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch, now, metrics });
  return { fake, market: createMarketService({ client, now }) };
}

test("Scout evaluates each local morning once with recorded moves, an opened call, a result and a fired alert", async (t) => {
  const directory = temp(t);
  let clock = noon;
  const now = () => clock;
  const calls = new CallStore(directory);
  const invites = new RoomInvites();
  const owner = human();
  for (const id of [room, chicago]) invites.registerOwner(id, owner.did, "Desk", new Date(noon).toISOString());
  const { fake, market } = marketHarness(now);
  const mark = await market.priceAt(jup, candle);
  function addCall(blockTime: number) {
    return calls.put({
      call: { ...vector.payload, room, did: owner.did, token: jup, horizon: "24h", direction: "down",
        entryAt: new Date(blockTime * 1_000).toISOString(), entryPriceUsd: "0.2" },
      entry: { ...mark, priceUsd: "0.2", at: new Date(blockTime * 1_000).toISOString() },
      signature: base58Encode(randomBytes(64)), cluster: "devnet", blockTime, sgtMint: null, exit: null,
    });
  }
  const feed = recordedFeed();
  feed.prices[jup] = mark.priceUsd;
  const alerts = new AlertEngine({ dataDir: directory, prices: feed.market.prices, now: feed.now });
  await alerts.create(owner.did, { ...aboveJup, room });
  await alerts.setRoomMove(owner.did, room, { token: jup, threshold: "0.5" });
  await alerts.evaluate();
  feed.advance(60_000);
  feed.prices[jup] = feed.high;
  await alerts.evaluate();
  const roomNotes = alerts.roomNodes(room, 0);
  const firedAlert = roomNotes.find((node) => node.type === "alert");
  assert.ok(firedAlert);
  assert.ok(roomNotes.some((node) => node.type === "token_card"));

  // Leave a due call for the digest's own settlement pass.
  const recent = addCall(candle);
  const mature = addCall(candle - day / 1_000);
  const filename = join(directory, "digest.sqlite");
  let engine = new RoomDigests(invites, alerts, { now, market, calls, filename });
  t.after(async () => { await engine.close(); invites.close(); });
  engine.configure(room, owner.did, "America/New_York", [owner.watch(jup, 1), owner.watch(bonk, 2)]);
  engine.configure(chicago, owner.did, "America/Chicago");
  const outsider = human();
  const removed = owner.watch(bonk, 3, "remove");
  engine.receiveWatch(room, owner.did, [removed, owner.watch(bonk, 2), outsider.watch(skr, 4),
    { ...removed, payload: { action: "remove", address: jup } }]);
  const before = fake.calls.length;
  await engine.evaluate();
  assert.equal(fake.calls.length, before, "no market requests before either room's morning");

  clock = open;
  await Promise.all([engine.evaluate(), engine.evaluate()]);
  const [node] = engine.roomNodes(room);
  assert.equal(engine.roomNodes(room).length, 1);
  assert.deepEqual(engine.roomNodes(chicago), []);
  assert.equal(node.author.kind, "agent");
  assert.equal(node.author.displayName, "Scout");
  assert.equal(node.type, "room_digest");
  assert.ok(verifyEd25519(roomNodeDigest(node, node.author), Buffer.from(node.sig.sig, "base64url"), didKeyToPublicKey(node.author.did)));
  const { payload } = node;
  assert.equal(payload.day, "2026-12-11");
  assert.equal(payload.since, "2026-12-10T13:00:00.000Z");
  assert.equal(payload.until, "2026-12-11T13:00:00.000Z");
  assert.deepEqual(payload.watch.tokens, [{ address: jup, symbol: "JUP", change24hPct: "-4.665811713876389",
    priceUsd: "0.191515074834895271671819160279504771631202714265793984641899812" }]);
  assert.deepEqual(payload.calls.opened.map((row) => row.signature), [recent.signature]);
  assert.deepEqual(payload.calls.resolved.map((row) => [row.signature, row.exitPriceUsd, row.returnPct]),
    [[mature.signature, "0.1899278283964653", "5.0360858"]]);
  assert.equal(calls.list(room).find((row) => row.signature === mature.signature)?.settledAt, open);
  assert.deepEqual(payload.alerts.fired.map((alert) => alert.id), [firedAlert.id]);
  assert.equal(payload.trending?.pool, "A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq");
  const digestRequests = fake.calls.slice(before);
  assert.equal(digestRequests.filter((call) => call.path.endsWith("/trending_pools")).length, 1);
  assert.equal(digestRequests.filter((call) => call.path.includes("simple/networks")).length, 1);
  assert.ok(digestRequests.some((call) => call.url.searchParams.get("before_timestamp") === String(candle)));

  await engine.close();
  engine = new RoomDigests(invites, alerts, { now, market, calls, filename });
  await engine.evaluate();
  assert.equal(fake.calls.length, before + digestRequests.length);
  assert.deepEqual(engine.roomNodes(room), [node]);
  engine.configure(room, owner.did, null);
  clock += 3_600_000;
  await engine.evaluate();
  assert.equal(engine.roomNodes(chicago).length, 1);
  engine.configure(chicago, owner.did, null);
  clock += day;
  const after = fake.calls.length;
  await engine.evaluate();
  assert.equal(fake.calls.length, after, "opted-out rooms spend no upstream reads on later mornings");
  assert.deepEqual(engine.roomNodes(room), [node], "previously published receipts remain available");
});

test("changing the setting during a tick cancels publication from that revision", async (t) => {
  const invites = new RoomInvites();
  const owner = human();
  invites.registerOwner(room, owner.did, "Desk", new Date(noon).toISOString());
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { fake, market } = marketHarness(() => open);
  const engine = new RoomDigests(invites, { roomNodes: () => [] }, { now: () => open, calls: new CallStore(temp(t)),
    market: { ...market, async prices(addresses) { started.resolve(); await release.promise; return market.prices(addresses); } },
  });
  t.after(async () => { release.resolve(); await engine.close(); invites.close(); });
  engine.configure(room, owner.did, "America/New_York", [owner.watch(jup, 1)]);
  const tick = engine.evaluate();
  await started.promise;
  engine.configure(room, owner.did, null);
  engine.configure(room, owner.did, "America/New_York", [owner.watch(bonk, 2)]);
  release.resolve();
  await tick;
  assert.deepEqual(engine.roomNodes(room), []);
  await engine.evaluate();
  assert.deepEqual(engine.roomNodes(room)[0].payload.watch.tokens.map((token) => token.address), [bonk]);
  assert.equal(fake.calls.filter((call) => call.path.endsWith("/trending_pools")).length, 1, "reuse the provider cache on retry");
});

test("each tick caps rooms and market reads, sharing the trending lookup across rooms", async (t) => {
  const calls = new CallStore(temp(t));
  const owner = human();
  const invites = new RoomInvites();
  let trendingReads = 0;
  const engine = new RoomDigests(invites, { roomNodes: () => [] }, { now: () => open, calls,
    market: {
      async prices() { assert.fail("no watched tokens"); },
      async priceAt() { assert.fail("no due calls"); },
      async trending() { trendingReads++; throw new MarketError("upstream"); },
    },
  });
  t.after(async () => { await engine.close(); invites.close(); });
  const rooms = Array.from({ length: 6 }, (_, index) => roomNodeId(noon, String(index)));
  for (const id of rooms) {
    invites.registerOwner(id, owner.did, "Desk", new Date(noon).toISOString());
    engine.configure(id, owner.did, "America/New_York");
  }
  await engine.evaluate();
  assert.equal(trendingReads, 1);
  assert.equal(rooms.flatMap((id) => engine.roomNodes(id)).length, 4);
  await engine.evaluate();
  assert.equal(trendingReads, 2);
  const nodes = rooms.flatMap((id) => engine.roomNodes(id));
  assert.equal(nodes.length, 6);
  assert.ok(nodes.every(({ payload }) => payload.trending === null));
});

for (const cached of [false, true]) {
  test(`a digest with a ${cached ? "stale" : "cold"} watch quote leaves the reserve for users`, async (t) => {
    let clock = open;
    const now = () => clock;
    const metrics = new MarketMetrics({ monthlyCredits: 3, now });
    const { market, fake } = marketHarness(now, metrics);
    const invites = new RoomInvites();
    const owner = human();
    const engine = new RoomDigests(invites, { roomNodes: () => [] }, { now, market, calls: new CallStore(temp(t)) });
    t.after(async () => { await engine.close(); invites.close(); metrics.close(); });
    invites.registerOwner(room, owner.did, "Desk", new Date(noon).toISOString());
    engine.configure(room, owner.did, "America/New_York", [owner.watch(jup, 1)]);

    await market.prices([cached ? jup : bonk]);
    clock += 15_000;
    await engine.evaluate(); // Trending spends the last credit available to the digest.
    assert.equal(fake.calls.length, 2);
    assert.equal(engine.roomNodes(room).length, 0);
    const paused = metrics.snapshot();
    assert.ok(paused.budget.optionalPaused);
    await engine.evaluate();
    assert.deepEqual(metrics.snapshot(), paused, "a paused tick skips even fresh cache lookups");
    assert.equal((await market.prices([jup])).stale, false);
    assert.equal(fake.calls.length, 3);

    clock = Date.parse("2027-01-01T13:00:00Z");
    await engine.evaluate();
    await engine.evaluate();
    assert.deepEqual(engine.roomNodes(room).map((node) => node.payload.day), ["2027-01-01"]);
    assert.equal(metrics.snapshot().month.restCalls, 2);
  });
}

test("morning follows daylight saving changes and includes half-hour zones", () => {
  assert.equal(morningDate(Date.parse("2026-03-08T11:59:00Z"), "America/New_York"), null);
  assert.equal(morningDate(Date.parse("2026-03-08T12:00:00Z"), "America/New_York"), "2026-03-08");
  assert.equal(morningDate(Date.parse("2026-12-11T12:00:00Z"), "America/New_York"), null);
  assert.equal(morningDate(Date.parse("2026-12-11T02:30:00Z"), "Asia/Kolkata"), "2026-12-11");
  assert.equal(morningDate(Date.parse("2026-12-11T06:30:00Z"), "Asia/Kolkata"), null);
});
