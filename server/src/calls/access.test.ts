import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { vector } from "../../test/helpers/call-contracts.js";
import { fakeCallRpc, signedAnchor } from "../../test/helpers/fake-call-rpc.js";
import { createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { inviteDevice } from "../../test/helpers/invite-device.js";
import { CONTRACT_TIME } from "../../test/helpers/market-contracts.js";
import { buildApp } from "../index.js";

test("room members can recheck a call and its named device must submit it first", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "call-access-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rpcUrl = "https://rpc.invalid/devnet";
  const marketUrl = "https://market.invalid/api/v3";
  for (const [name, value] of Object.entries({ DATA_DIR: dir, COINGECKO_API_KEY: randomUUID(), COINGECKO_BASE_URL: marketUrl, SOLANA_DEVNET_RPC: rpcUrl })) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  t.mock.method(Date, "now", () => CONTRACT_TIME);
  const rpc = fakeCallRpc();
  const market = createFakeCoingecko();
  t.mock.method(globalThis, "fetch", async (url: string | URL, init: RequestInit) => {
    if (String(url).startsWith(marketUrl + "/")) return market.fetch(url, init);
    assert.equal(String(url), rpcUrl);
    return rpc.send(url, init);
  });
  const app = await buildApp();
  t.after(() => app.close());
  const owner = inviteDevice(), guest = inviteDevice(), stranger = inviteDevice();
  const wallet = Keypair.generate();
  const room = "01KABCDEF0123456789ABCDEFG";
  const call = { ...vector.payload, room, did: owner.did, caller: wallet.publicKey.toBase58() };
  const anchor = signedAnchor(call, wallet);
  rpc.records.set(anchor.signature, { ...anchor, blockTime: 1796970120 });
  const verify = (member: typeof owner) => app.inject({ method: "POST", url: "/v1/calls/verify", headers: member.headers,
    payload: { cluster: "devnet", call, signature: anchor.signature } });
  const history = `/v1/calls?room=${room}`;
  const board = `/v1/calls/leaderboard?room=${room}`;

  const issued = await app.inject({ method: "POST", url: `/v1/rooms/${room}/invites`, headers: owner.headers,
    payload: { title: "Crew", createdAt: new Date(CONTRACT_TIME).toISOString() } });
  assert.equal(issued.statusCode, 201);
  const joined = await app.inject({ method: "POST", url: `/v1/invites/${issued.json().token}/accept`, headers: guest.headers, payload: { roomId: room } });
  assert.equal(joined.statusCode, 200);

  assert.equal((await verify(guest)).json().error, "wrong_device");
  assert.equal((await verify(stranger)).json().error, "room_forbidden");
  assert.equal(market.calls.length + rpc.reads.length, 0);
  const receipt = await verify(owner);
  assert.equal(receipt.statusCode, 200);
  const reads = rpc.reads.length + market.calls.length;
  assert.ok(reads > 0);
  const replay = await verify(guest);
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.json(), receipt.json());
  assert.equal((await verify(stranger)).statusCode, 403);
  for (const url of [history, board]) assert.equal((await app.inject({ url, headers: stranger.headers })).statusCode, 403);
  assert.equal(rpc.reads.length + market.calls.length, reads);
  assert.equal((await app.inject({ url: history, headers: guest.headers })).json().calls[0].signature, anchor.signature);
  assert.equal((await app.inject({ url: board, headers: owner.headers })).json().leaderboard[0].wallet, call.caller);
});
