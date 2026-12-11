import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Keypair } from "@solana/web3.js";
import { randomBytes } from "node:crypto";
import { callsHarness, captureCallContracts, vector } from "../../test/helpers/call-contracts.js";
import { signedAnchor } from "../../test/helpers/fake-call-rpc.js";
import { MarketError } from "../market/client.js";
import { loadSeekerSigner } from "../seeker/attestation.js";
import type { CallPayload } from "./spec.js";

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "bond-calls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const blockTime = 1796970120;
const roomQuery = `?room=${encodeURIComponent(vector.payload.room)}`;

test("call verification, room history and leaderboard match the shared response contracts", async (t) => {
  const contracts = await captureCallContracts(tempDir(t));
  for (const [name, response] of Object.entries(contracts)) {
    const contract = new URL(`../../test/contracts/${name}.json`, import.meta.url);
    assert.deepEqual(response, JSON.parse(readFileSync(contract, "utf8")));
  }
  const [open, resolved] = contracts.calls.calls;
  assert.equal(open.status, "open");
  assert.equal(open.entry.priceUsd, "0.1899278283964653");
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.call.direction, "down");
  assert.equal(contracts["calls-leaderboard"].leaderboard[0].wins, 1);
});

test("invalid anchors and unknown mints never enter a room or leaderboard", async (t) => {
  const { app, rpc, fake, post } = await callsHarness(tempDir(t));
  t.after(() => app.close());
  const payer = Keypair.generate();
  const call = { ...vector.payload, caller: payer.publicKey.toBase58() };
  for (const [anchor, fields, code] of [
    [signedAnchor(call, payer, { memos: ["other"] }), {}, "wrong_memo"],
    [signedAnchor(call, Keypair.generate()), {}, "wrong_signer"],
    [signedAnchor(call, payer), { confirmation: "processed" }, "not_finalized"],
    [signedAnchor(call, payer), { blockTime: blockTime - 1000 }, "wrong_time"],
  ] as const) {
    rpc.records.set(anchor.signature, { ...anchor, blockTime, ...fields });
    const response = await post({ call, signature: anchor.signature, cluster: "devnet" });
    assert.ok(response.statusCode >= 400);
    assert.equal(response.json().error, code);
  }
  assert.equal(fake.calls.length, 0, "no paid read before a valid anchor");
  const unknown = { ...call, token: Keypair.generate().publicKey.toBase58() };
  const anchor = signedAnchor(unknown, payer);
  rpc.records.set(anchor.signature, { ...anchor, blockTime });
  const missing = await post({ call: unknown, signature: anchor.signature, cluster: "devnet" });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, "no_candle");
  assert.deepEqual((await app.inject(`/v1/calls${roomQuery}`)).json().calls, []);
  assert.deepEqual((await app.inject(`/v1/calls/leaderboard${roomQuery}`)).json().leaderboard, []);
});

test("duplicate submissions share a single verification and survive restart without upstream reads", async (t) => {
  const dir = tempDir(t);
  const first = await callsHarness(dir);
  t.after(() => first.app.close());
  const payer = Keypair.generate();
  const call = { ...vector.payload, caller: payer.publicKey.toBase58(), entryPriceUsd: "999" };
  const anchor = signedAnchor(call, payer);
  const input = { call, signature: anchor.signature, cluster: "mainnet" };
  first.rpc.records.set(anchor.signature, { ...anchor, blockTime });
  const [a, b] = await Promise.all([first.post(input), first.post(input)]);
  assert.equal(a.statusCode, 200);
  assert.equal(b.payload, a.payload);
  assert.equal(a.json().cluster, "mainnet-beta");
  assert.equal(a.json().entry.priceUsd, "0.1899278283964653");
  assert.equal(a.json().resolvesAt, "2026-12-12T06:22:00.000Z");
  assert.equal(first.rpc.reads.length, 3);
  assert.equal(first.rpc.reads[0].url, process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com");
  assert.equal(first.fake.calls.length, 2);

  const restarted = await callsHarness(dir);
  t.after(() => restarted.app.close());
  assert.equal((await restarted.post({ ...input, cluster: "mainnet-beta" })).payload, a.payload);
  for (const changes of [{ cluster: "devnet" }, { call: { ...call, direction: "down" } }]) {
    assert.equal((await restarted.post({ ...input, ...changes })).json().error, "signature_conflict");
  }
  assert.equal(restarted.rpc.reads.length, 0);
  assert.equal(restarted.fake.calls.length, 0);
  assert.equal((await restarted.app.inject(`/v1/calls${roomQuery}`)).json().calls.length, 1);
  assert.deepEqual((await restarted.app.inject("/v1/calls?room=elsewhere")).json().calls, []);
});

test("missing horizon candles stay unscored and retry at the same instant rather than taking a later spot price", async (t) => {
  const week = 7 * 86400;
  let now = (blockTime + week - 1) * 1000;
  let exit: string | null = null;
  const reads: number[] = [];
  const market = {
    async priceAt(_address: unknown, time: unknown) {
      reads.push(Number(time));
      const priceUsd = time === blockTime ? "0.00000008" : exit;
      if (!priceUsd) throw new MarketError("no_candle");
      return { priceUsd, tf: "1m" as const, at: new Date(Number(time) * 1000).toISOString(), poolAddress: vector.payload.token };
    },
    async prices() { throw new MarketError("upstream"); },
  };
  const { app, rpc, post } = await callsHarness(tempDir(t), { market, now: () => now });
  t.after(() => app.close());
  const payer = Keypair.generate();
  const call: CallPayload = { ...vector.payload, caller: payer.publicKey.toBase58(), direction: "down", horizon: "7d" };
  const anchor = signedAnchor(call, payer);
  rpc.records.set(anchor.signature, { ...anchor, blockTime });
  assert.equal((await post({ call, signature: anchor.signature, cluster: "devnet" })).statusCode, 200);
  const list = async () => (await app.inject(`/v1/calls${roomQuery}`)).json().calls[0];
  const board = async () => (await app.inject(`/v1/calls/leaderboard${roomQuery}`)).json().leaderboard[0];
  const open = await list();
  assert.equal(open.status, "open");
  assert.equal(open.returnPct, null);
  assert.deepEqual(reads, [blockTime]);
  now += 1000;
  assert.equal((await list()).status, "awaiting_price");
  assert.equal((await board()).resolved, 0);
  exit = "0.00000006";
  now += 3_600_000;
  const resolved = await list();
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.returnPct, "25");
  assert.deepEqual(reads, [blockTime, blockTime + week, blockTime + week, blockTime + week]);
  exit = "9";
  assert.deepEqual(await list(), resolved);
  assert.equal((await board()).bestReturnPct, "25");
  assert.equal(reads.length, 4, "a settled call never re-prices");
});

test("a fresh finalized call can retry the same signature when its entry candle closes", async (t) => {
  let now = blockTime * 1000;
  const { app, rpc, post } = await callsHarness(tempDir(t), { now: () => now });
  t.after(() => app.close());
  const payer = Keypair.generate();
  const call = { ...vector.payload, caller: payer.publicKey.toBase58() };
  const anchor = signedAnchor(call, payer);
  rpc.records.set(anchor.signature, { ...anchor, blockTime });
  const input = { call, signature: anchor.signature, cluster: "devnet" };
  const pending = await post(input);
  assert.equal(pending.statusCode, 409);
  assert.equal(pending.json().error, "price_pending");
  now += 60_000;
  const verified = await post(input);
  assert.equal(verified.statusCode, 200);
  assert.equal(verified.json().entry.priceUsd, "0.1899278283964653");
});

test("reject malformed submissions and missing or repeated room queries without upstream traffic", async (t) => {
  const { app, rpc, fake, post } = await callsHarness(tempDir(t));
  t.after(() => app.close());
  const input = { call: vector.payload, signature: "1".repeat(64), cluster: "devnet" };
  for (const change of [{ cluster: "https://rpc.invalid" }, { cluster: "testnet" }, { signature: "x" }, { signature: "#".repeat(80) }, { sgtMint: vector.payload.token }]) {
    assert.equal((await post({ ...input, ...change })).statusCode, 400);
  }
  for (const route of ["/v1/calls", "/v1/calls/leaderboard"]) {
    for (const suffix of ["", "?room=a&room=b", "?room=%00"]) assert.equal((await app.inject(route + suffix)).statusCode, 400);
  }
  assert.equal((await post({ ...input, call: { ...vector.payload, room: "a".repeat(8192) } })).statusCode, 413);
  assert.equal(rpc.reads.length, 0);
  assert.equal(fake.calls.length, 0);
});

test("only the server's Seeker attestation for the signed device and wallet can attach a leaderboard identity", async (t) => {
  const dir = tempDir(t);
  const secret = randomBytes(32).toString("base64url");
  const previous = process.env.SERVER_SIGNING_SECRET;
  process.env.SERVER_SIGNING_SECRET = secret;
  t.after(() => { if (previous === undefined) delete process.env.SERVER_SIGNING_SECRET; else process.env.SERVER_SIGNING_SECRET = previous; });
  const { app, rpc, post } = await callsHarness(dir);
  t.after(() => app.close());
  const payer = Keypair.generate();
  const call = { ...vector.payload, caller: payer.publicKey.toBase58() };
  const anchor = signedAnchor(call, payer);
  rpc.records.set(anchor.signature, { ...anchor, blockTime });
  const input = { call, signature: anchor.signature, cluster: "devnet" };
  const signer = loadSeekerSigner(dir, secret);
  const sgt = Keypair.generate().publicKey.toBase58();
  const proof = signer.attest(call.did, call.caller, sgt, call.entryAt);
  for (const attestation of [
    { ...proof, sgtMint: call.token }, { ...proof, publicKey: call.caller },
    signer.attest(call.did, sgt, sgt, call.entryAt), signer.attest(vector.payload.did + "x", call.caller, sgt, call.entryAt),
    loadSeekerSigner(dir, randomBytes(32).toString("base64url")).attest(call.did, call.caller, sgt, call.entryAt),
  ]) assert.equal((await post({ ...input, attestation })).json().error, "invalid_attestation");
  assert.equal(rpc.reads.length, 0);
  assert.equal((await post(input)).json().sgtMint, null);
  assert.equal((await post({ ...input, attestation: proof })).json().sgtMint, sgt);
  assert.equal((await post(input)).json().sgtMint, sgt, "a replay cannot remove the badge");
  const rows = (await app.inject(`/v1/calls/leaderboard${roomQuery}`)).json().leaderboard;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].caller, rows[0].wallet, rows[0].did, rows[0].calls], [sgt, call.caller, call.did, 1]);
});
