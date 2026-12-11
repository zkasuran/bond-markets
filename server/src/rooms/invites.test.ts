import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../index.js";
import { inviteDevice } from "../../test/helpers/invite-device.js";
import { INVITE_TOKEN, INVITE_TTL_MS, RoomInvites } from "./invites.js";

const roomId = "01KABCDEF0123456789ABCDEFG";
const otherRoom = "01KABCDEF0123456789ABCDEFX";
const room = { title: "Night desk", createdAt: "2026-12-01T12:00:00.000Z" };
const url = `/v1/rooms/${roomId}/invites`;
const acceptUrl = (token: string) => `/v1/invites/${token}/accept`;

test("invite routes require a device session and bind issuance to the room owner", async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  const owner = inviteDevice();
  const guest = inviteDevice();
  const post = { method: "POST" as const, url, payload: room };
  assert.equal((await app.inject(post)).statusCode, 401);
  for (const maxUses of [0, 51, 1.5, "5"]) {
    assert.equal((await app.inject({ ...post, headers: owner.headers, payload: { ...room, maxUses } })).statusCode, 400);
  }
  const created = await app.inject({ ...post, headers: owner.headers });
  assert.equal(created.statusCode, 201);
  const invite = created.json();
  assert.match(invite.token, INVITE_TOKEN);
  assert.equal(invite.maxUses, 1);
  assert.equal((await app.inject({ ...post, headers: guest.headers })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: acceptUrl(invite.token), payload: { roomId } })).statusCode, 401);
});

test("link previews, a wrong room and a modified signature spend no uses", async (t) => {
  const clock = Date.parse("2026-12-01T12:00:00.000Z");
  const app = await buildApp({ invites: new RoomInvites(":memory:", () => clock) });
  t.after(() => app.close());
  const owner = inviteDevice();
  const guest = inviteDevice();
  const res = await app.inject({ method: "POST", url, headers: owner.headers, payload: room });
  const { token, expiresAt } = res.json();
  const issuedContract = JSON.parse(readFileSync(new URL("../../test/contracts/room-invite.json", import.meta.url), "utf8"));
  assert.match(issuedContract.token, INVITE_TOKEN);
  assert.match(token, INVITE_TOKEN);
  assert.deepEqual(res.json(), { ...issuedContract, token });
  assert.equal(expiresAt, clock + INVITE_TTL_MS);
  const page = await app.inject(`/join/${roomId}?t=${token}`);
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes(`href="bondmarkets://join/${roomId}?t=${token}"`));
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.equal(page.headers["cache-control"], "no-store");
  assert.equal((await app.inject(`/join/${roomId}?t=${token}&t=bad`)).statusCode, 400);
  const redeem = { method: "POST" as const, url: acceptUrl(token), headers: guest.headers, payload: { roomId } };
  const changedTag = token.slice(0, -1) + (token.endsWith("a") ? "b" : "a");
  assert.equal((await app.inject({ ...redeem, url: acceptUrl(changedTag) })).statusCode, 404);
  assert.equal((await app.inject({ ...redeem, payload: { roomId: otherRoom } })).statusCode, 400);
  const joined = await app.inject(redeem);
  assert.equal(joined.statusCode, 200);
  assert.deepEqual(joined.json(), { room: { id: roomId, ...room }, ownerDid: owner.did });
  const acceptedContract = JSON.parse(readFileSync(new URL("../../test/contracts/room-invite-accepted.json", import.meta.url), "utf8"));
  assert.deepEqual(joined.json(), { ...acceptedContract, ownerDid: owner.did });
  assert.equal((await app.inject(redeem)).statusCode, 200);
  assert.equal((await app.inject({ ...redeem, headers: inviteDevice().headers })).statusCode, 410);
});

test("a multi-use link admits exactly N distinct devices under concurrent requests", async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  const issued = await app.inject({ method: "POST", url, headers: inviteDevice().headers, payload: { ...room, maxUses: 3 } });
  const { token } = issued.json();
  const attempts = Array.from({ length: 6 }, () => app.inject({ method: "POST", url: acceptUrl(token), headers: inviteDevice().headers, payload: { roomId } }));
  const statuses = (await Promise.all(attempts)).map((r) => r.statusCode).sort();
  assert.deepEqual(statuses, [200, 200, 200, 410, 410, 410]);
});

test("expiry is exclusive and the spent allowance and membership survive reopening the database", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bond-room-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "rooms.sqlite");
  let now = Date.now();
  let store = new RoomInvites(path, () => now);
  const token = store.issue(roomId, "owner", { ...room, maxUses: 2 }).token;
  store.accept(token, roomId, "first");
  store.close();
  store = new RoomInvites(path, () => now);
  t.after(() => store.close());
  assert.equal(store.canSync(roomId, "first"), true);
  assert.equal(store.canSync(roomId, "second"), false);
  store.accept(token, roomId, "second");
  assert.throws(() => store.accept(token, roomId, "third"), /used up/);
  const fresh = store.issue(roomId, "owner", room);
  now = fresh.expiresAt;
  assert.throws(() => store.accept(fresh.token, roomId, "third"), /expired/);
  assert.equal(store.canSync(roomId, "third"), false);
  assert.equal(store.canSync(roomId, "second"), true);
});
