import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inviteDevice } from "../../test/helpers/invite-device.js";
import { buildApp } from "../index.js";
import { RoomInvites } from "../rooms/invites.js";

const roomId = "01KABCDEF0123456789ABCDEFG";
const url = `/v1/rooms/${roomId}/digest`;
const title = "New York desk";
const createdAt = "2026-12-11T06:00:00.000Z";

function contract(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../../test/contracts/room-digest-${name}.json`, import.meta.url), "utf8"));
}

test("only the owner can opt in and out using the room digest settings contract", async (t) => {
  const invites = new RoomInvites();
  const app = await buildApp({ invites, digests: { now: () => Date.parse("2026-12-11T12:30:00Z") } });
  t.after(() => app.close());
  const owner = inviteDevice();
  const member = inviteDevice();
  const payload = { enabled: true, timeZone: "America/New_York", title, createdAt };
  const put = (data: unknown, headers = owner.headers) => app.inject({ method: "PUT", url,
    headers: { ...headers, "content-type": "application/json" }, payload: JSON.stringify(data) });
  const read = (headers = owner.headers) => app.inject({ url, headers });

  assert.equal((await app.inject(url)).statusCode, 401);
  assert.deepEqual((await read()).json(), contract("disabled"));
  assert.equal((await put({ ...payload, timeZone: "Not/AZone" })).statusCode, 400);
  assert.equal(invites.ownerDid(roomId), undefined);
  assert.equal((await put({ ...payload, watch: Array(65).fill(null) })).statusCode, 400);
  const enabled = await put(payload);
  assert.equal(enabled.statusCode, 200);
  assert.deepEqual(enabled.json(), contract("enabled"));
  assert.equal(invites.ownerDid(roomId), owner.did);
  assert.deepEqual((await read()).json(), contract("enabled"));

  const invite = invites.issue(roomId, owner.did, { title, createdAt });
  invites.accept(invite.token, roomId, member.did);
  assert.equal((await read(member.headers)).statusCode, 403);
  assert.equal((await put({ enabled: false }, member.headers)).statusCode, 403);
  assert.deepEqual((await put({ enabled: false })).json(), contract("disabled"));
  assert.deepEqual((await read()).json(), contract("disabled"));
  assert.equal(invites.canSync(roomId, member.did), true);
});
