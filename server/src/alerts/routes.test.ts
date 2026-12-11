import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { aboveJup, captureAlertContracts, deviceSession, recordedFeed } from "../../test/helpers/alerts.js";
import { config } from "../config.js";
import { buildApp } from "../index.js";
import { AlertEngine } from "./engine.js";
import { MINUTE } from "./rules.js";

async function setup(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "bond-alert-api-"));
  const feed = recordedFeed();
  const engine = new AlertEngine({ dataDir, prices: feed.market.prices, now: feed.now });
  const app = await buildApp({ alerts: engine });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { app, engine, feed };
}

test("the alert endpoints match all four recorded response contracts", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "bond-alert-contract-"));
  try {
    const actual = await captureAlertContracts(dataDir);
    for (const [name, body] of Object.entries(actual)) {
      const file = new URL(`../../test/contracts/${name}.json`, import.meta.url);
      assert.deepEqual(body, JSON.parse(await readFile(file, "utf8")), name);
    }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("management and inbox require a device session, scope ownership to its DID and validate inputs", async (t) => {
  const { app, feed } = await setup(t);
  const operator = randomUUID();
  const original = config.bondBearer;
  config.bondBearer = operator;
  t.after(() => { config.bondBearer = original; });
  const routes = [
    { method: "POST", url: "/v1/alerts", payload: aboveJup }, { method: "GET", url: "/v1/alerts?room=crew" },
    { method: "DELETE", url: "/v1/alerts/missing" }, { method: "GET", url: "/v1/alerts/inbox?since=0" },
  ] as const;
  for (const r of routes) {
    assert.equal((await app.inject(r)).statusCode, 401);
    assert.equal((await app.inject({ ...r, headers: { authorization: `Bearer ${operator}` } })).statusCode, 403);
  }
  const owner = await deviceSession(app), stranger = await deviceSession(app);
  const { headers } = owner;
  const added = await app.inject({ method: "POST", url: "/v1/alerts", headers, payload: aboveJup });
  assert.equal(added.statusCode, 201);
  const rule = added.json().rule;
  assert.deepEqual((await app.inject({ url: "/v1/alerts?room=crew", headers })).json(), { rules: [rule] });
  assert.deepEqual((await app.inject({ url: `/v1/alerts?room=crew&did=${owner.did}`, headers: stranger.headers })).json(), { rules: [] });
  assert.equal((await app.inject({ method: "DELETE", url: `/v1/alerts/${rule.id}`, headers: stranger.headers })).statusCode, 404);
  assert.deepEqual((await app.inject({ url: "/v1/alerts?room=other", headers })).json(), { rules: [] });
  for (const payload of [{ ...aboveJup, owner: stranger.did }, { ...aboveJup, threshold: 1 }, { room: "a" }]) {
    assert.equal((await app.inject({ method: "POST", url: "/v1/alerts", headers, payload })).statusCode, 400);
  }
  assert.equal((await app.inject({ method: "POST", url: "/v1/alerts", headers, payload: { ...aboveJup, room: "x".repeat(3000) } })).statusCode, 413);
  for (const url of ["/v1/alerts", "/v1/alerts?room=a&room=b", ...["-1", "1.5", "NaN", "9007199254740993", "0&since=2"].map((s) => `/v1/alerts/inbox?since=${s}`)]) {
    assert.equal((await app.inject({ url, headers })).statusCode, 400, url);
  }
  assert.equal(feed.fake.calls.length, 0, "managing rules spends no market requests");
  assert.equal((await app.inject({ method: "DELETE", url: `/v1/alerts/${rule.id}`, headers })).statusCode, 200);
  assert.deepEqual((await app.inject({ url: "/v1/alerts?room=crew", headers })).json(), { rules: [] });
});

test("exclusive inbox cursors page simultaneous crossings without leaking another room or earlier deliveries", async (t) => {
  const { app, feed, engine } = await setup(t);
  const member = await deviceSession(app), late = await deviceSession(app);
  await engine.join("crew", member.did);
  for (let i = 0; i < 102; i++) await engine.create(`owner${Math.floor(i / 50)}`, aboveJup);
  await engine.create("elsewhere", { ...aboveJup, room: "another" });
  await engine.evaluate();
  feed.advance(MINUTE);
  feed.prices[aboveJup.token] = feed.high;
  await engine.evaluate();
  await engine.join("crew", late.did);
  const read = async (did: typeof member, since: number) => (await app.inject({ url: `/v1/alerts/inbox?since=${since}`, headers: did.headers })).json();
  const first = await read(member, 0);
  assert.equal(first.entries.length, 100);
  const second = await read(member, first.nextSince);
  assert.equal(second.entries.length, 2);
  const all = [...first.entries, ...second.entries];
  assert.ok(all.every((e) => e.node.roomId === "crew" && e.node.createdAt === all[0].node.createdAt));
  assert.equal(new Set(all.map((e) => e.node.id)).size, 102);
  assert.deepEqual(await read(member, second.nextSince), { entries: [], nextSince: second.nextSince });
  assert.deepEqual(await read(late, 0), { entries: [], nextSince: 0 });
});

test("the invite roster governs alert creation, firing and inbox delivery once a room is shared", async (t) => {
  const { app, engine, feed } = await setup(t);
  const room = "01KABCDEF0123456789ABCDEFG";
  const owner = await deviceSession(app), guest = await deviceSession(app), prior = await deviceSession(app);
  const add = ({ headers }: typeof owner) => app.inject({ method: "POST", url: "/v1/alerts", headers, payload: { ...aboveJup, room } });
  const inbox = async ({ headers }: typeof owner) => (await app.inject({ url: "/v1/alerts/inbox", headers })).json();

  assert.equal((await add(prior)).statusCode, 201);
  await engine.evaluate();
  const issued = await app.inject({ method: "POST", url: `/v1/rooms/${room}/invites`, headers: owner.headers,
    payload: { title: "Crew", createdAt: new Date(feed.now()).toISOString() } });
  assert.equal(issued.statusCode, 201);
  assert.equal((await add(prior)).statusCode, 403);
  const accepted = await app.inject({ method: "POST", url: `/v1/invites/${issued.json().token}/accept`,
    headers: guest.headers, payload: { roomId: room } });
  assert.equal(accepted.statusCode, 200);
  assert.equal((await add(guest)).statusCode, 201);

  feed.advance(MINUTE);
  await engine.evaluate();
  feed.advance(MINUTE);
  feed.prices[aboveJup.token] = feed.high;
  await engine.evaluate();
  assert.equal((await inbox(guest)).entries.length, 1);
  assert.deepEqual((await inbox(prior)).entries, []);
});
