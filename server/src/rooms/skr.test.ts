import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { base58Encode, didKeyToPublicKey } from "../agent/skills.js";
import { buildApp } from "../index.js";
import { inviteDevice } from "../../test/helpers/invite-device.js";
import { RoomInvites } from "./invites.js";

const SKR = "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3";
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const roomId = "01KABCDEF0123456789ABCDEFG";
const room = { title: "Seeker desk", createdAt: "2026-12-11T12:00:00.000Z" };
const rooms = `/v1/rooms/${roomId}`;

function contract(name: string) {
  return JSON.parse(readFileSync(new URL(`../../test/contracts/${name}.json`, import.meta.url), "utf8"));
}

type Device = ReturnType<typeof inviteDevice>;

function bindWallet(device: Device, version = 1, now = Date.now()) {
  const wallet = inviteDevice();
  const binding = {
    did: device.did, walletAddress: base58Encode(didKeyToPublicKey(wallet.did)), nonce: randomBytes(16).toString("hex"),
    context: "bond:wallet-did-binding:v1", version, issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
  };
  const message = Buffer.from([
    "Bond wallet binding v1", `context: ${binding.context}`, `did: ${binding.did}`, `wallet: ${binding.walletAddress}`,
    `nonce: ${binding.nonce}`, `version: ${binding.version}`, `issued: ${binding.issuedAt}`, `expires: ${binding.expiresAt}`,
  ].join("\n"));
  return { ...binding, walletSignature: wallet.signBytes(message), didSignature: device.signBytes(message) };
}

async function fixture(t: TestContext, store = new RoomInvites()) {
  const balances = new Map<string, string[]>();
  const lookups: string[] = [];
  const upstream = { down: false, genesis: MAINNET, beforeAccounts: async () => {} };
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    if (upstream.down) throw new Error("RPC diagnostic");
    const { method, id, params } = JSON.parse(init.body as string);
    if (method === "getGenesisHash") return Response.json({ jsonrpc: "2.0", id, result: upstream.genesis });
    assert.equal(method, "getTokenAccountsByOwner");
    const [owner, filter, options] = params;
    assert.deepEqual(filter, { mint: SKR });
    assert.equal(options.encoding, "jsonParsed");
    assert.equal(options.commitment ?? "finalized", "finalized");
    assert.ok(init.signal instanceof AbortSignal);
    lookups.push(owner);
    await upstream.beforeAccounts();
    const value = (balances.get(owner) ?? []).map((amount) => ({
      pubkey: SKR,
      account: { owner: TOKEN_PROGRAM, data: { program: "spl-token", parsed: { type: "account", info: {
        owner, mint: SKR, state: "initialized", tokenAmount: { amount },
      } } } },
    }));
    return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 8 }, value } });
  });
  const app = await buildApp({ invites: store });
  t.after(() => app.close());
  const owner = inviteDevice();
  const post = (device: Device, url: string, payload: object) => app.inject({ method: "POST", url, headers: device.headers, payload });
  async function issue(payload: object = room) {
    const result = await post(owner, `${rooms}/invites`, payload);
    assert.equal(result.statusCode, 201, result.body);
    return result.json().token as string;
  }
  return { owner, post, issue, balances, lookups, upstream, store,
    accept: (device: Device, token: string, binding?: unknown) => post(device, `/v1/invites/${token}/accept`, { roomId, binding }),
  };
}

test("a gated room requires a current bound wallet and positive mainnet SKR at join", async (t) => {
  const f = await fixture(t);
  const guest = inviteDevice();
  const binding = bindWallet(guest);
  const registered = await f.post(f.owner, `${rooms}/skr-only`, room);
  assert.equal(registered.statusCode, 201);
  assert.deepEqual(registered.json(), contract("room-skr-only"));
  assert.equal(f.store.canSync(roomId, guest.did), false);
  assert.equal((await f.post(guest, `${rooms}/skr-only`, room)).statusCode, 403);
  const token = await f.issue({ ...room, skrOnly: false });

  for (const proof of [undefined, bindWallet(f.owner), bindWallet(guest, 1, Date.now() - 7_200_000)]) {
    const denied = await f.accept(guest, token, proof);
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.json().code, "skr_binding_required");
  }
  assert.deepEqual(f.lookups, []);

  f.balances.set(binding.walletAddress, ["0"]);
  const zero = await f.accept(guest, token, binding);
  assert.equal(zero.statusCode, 403);
  assert.equal(zero.json().code, "skr_required");
  assert.equal(f.store.canSync(roomId, guest.did), false);

  f.upstream.genesis = "devnet";
  const unavailable = await f.accept(guest, token, binding);
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().code, "skr_unavailable");
  assert.deepEqual(f.lookups, [binding.walletAddress]);

  f.upstream.genesis = MAINNET;
  f.balances.set(binding.walletAddress, ["0", "1"]);
  const accepted = await f.accept(guest, token, binding);
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.deepEqual(accepted.json(), { room: { ...room, id: roomId, skrOnly: true }, ownerDid: f.owner.did });
  assert.equal(f.store.canSync(roomId, guest.did), true);
  f.upstream.down = true;
  assert.deepEqual((await f.accept(guest, token)).json(), accepted.json());
  assert.equal((await f.accept(inviteDevice(), token)).statusCode, 410);
});

test("two eligible guests checking holdings concurrently still spend one invite use", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const token = await f.issue({ ...room, skrOnly: true });
  const bothArrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.upstream.beforeAccounts = () => {
    if (f.lookups.length === 2) bothArrived.resolve();
    return release.promise;
  };
  t.signal.addEventListener("abort", () => release.resolve(), { once: true });
  const joining = Array.from({ length: 2 }, () => {
    const guest = inviteDevice();
    const binding = bindWallet(guest);
    f.balances.set(binding.walletAddress, ["1"]);
    return f.accept(guest, token, binding);
  });
  try {
    await bothArrived.promise;
    assert.deepEqual(f.store.roster(roomId)?.people, []);
  } finally {
    release.resolve();
  }
  assert.deepEqual((await Promise.all(joining)).map((r) => r.statusCode).sort(), [200, 410]);
  assert.equal(f.store.roster(roomId)?.people.length, 1);
});

test("room badges come from both a member binding and an SKR balance", async (t) => {
  const f = await fixture(t);
  const ownerBinding = bindWallet(f.owner);
  const guest = inviteDevice();
  const outsider = inviteDevice();
  const guestBinding = bindWallet(guest);
  f.balances.set(ownerBinding.walletAddress, ["1"]);
  f.balances.set(guestBinding.walletAddress, ["0"]);
  const token = await f.issue({ ...room, binding: ownerBinding, maxUses: 2 });
  assert.equal((await f.accept(guest, token, guestBinding)).statusCode, 200);
  assert.equal((await f.accept(inviteDevice(), token)).statusCode, 200);
  assert.deepEqual(f.lookups, []);

  const path = `${rooms}/skr-holders`;
  assert.equal((await f.post(outsider, path, {})).statusCode, 403);
  assert.deepEqual(f.lookups, []);
  const reply = await f.post(guest, path, {});
  assert.equal(reply.statusCode, 200);
  assert.deepEqual(reply.json(), { ...contract("room-skr-holders"), holders: [f.owner.did] });
  assert.deepEqual(f.lookups.sort(), [ownerBinding.walletAddress, guestBinding.walletAddress].sort());

  const rebound = bindWallet(f.owner, 2);
  assert.deepEqual((await f.post(f.owner, path, { binding: rebound })).json(), { holders: [], unavailable: false });
  assert.deepEqual((await f.post(f.owner, path, { binding: ownerBinding })).json(), { holders: [], unavailable: false });
});

test("SKR-only registration persists across a server restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bond-skr-room-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "rooms.sqlite");
  let store = new RoomInvites(path);
  store.createSkrRoom(roomId, "owner", room);
  store.close();
  store = new RoomInvites(path);
  t.after(() => store.close());
  assert.equal(store.canSync(roomId, "guest"), false);
  const { token } = store.issue(roomId, "owner", room);
  assert.equal(store.requiresSkr(token, roomId, "guest"), true);
  assert.throws(() => store.accept(token, roomId, "guest"), /requires SKR/);
});
