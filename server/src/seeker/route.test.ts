import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ACCOUNT_SIZE, AccountType, ExtensionType, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { createSignInMessage } from "@solana/wallet-standard-util";
import { base58Encode } from "../agent/skills.js";
import { buildApp } from "../index.js";
import { issueSession, issueSessionChallenge, sessionMessageBytes } from "../session.js";
import type { SeekerAttestation } from "./attestation.js";
import { SeekerChallenges, type SeekerChallenge } from "./siws.js";

const RPC = "https://mainnet.bond.test";
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SGT_GROUP = new PublicKey("GT22s89nU4iWFkNXj1Bw6uYhJJWDRPpShHt4Bk8f99Te");

function identity() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const did = "did:key:z" + base58Encode(Buffer.concat([Buffer.from([0xed, 1]), raw]));
  const address = new PublicKey(raw).toBase58();
  const challenge = issueSessionChallenge();
  const proof = sign(null, sessionMessageBytes(did, challenge), privateKey).toString("base64url");
  const session = issueSession({ did, challenge, signature: proof })!;
  return {
    address, did, headers: { authorization: `Bearer ${session.token}` },
    signIn(payload: SeekerChallenge) {
      const message = createSignInMessage({ ...payload, address });
      return {
        address: raw.toString("base64"), signed_message: Buffer.from(message).toString("base64"),
        signature: sign(null, message, privateKey).toString("base64"), signature_type: "ed25519",
      };
    },
  };
}

// Synthetic Token-2022 data crosses the real SDK's RPC and mint-extension decoders.
function mintData(mint: string, group = SGT_GROUP, metadata = SGT_GROUP): string {
  const base = Buffer.alloc(ACCOUNT_SIZE + 1);
  base[ACCOUNT_SIZE] = AccountType.Mint;
  function extension(type: ExtensionType, value: Buffer) {
    const header = Buffer.alloc(4);
    header.writeUInt16LE(type);
    header.writeUInt16LE(value.length, 2);
    return Buffer.concat([header, value]);
  }
  const memberNumber = Buffer.alloc(8);
  memberNumber.writeBigUInt64LE(1n);
  return Buffer.concat([
    base,
    extension(ExtensionType.MetadataPointer, Buffer.concat([Buffer.alloc(32), metadata.toBuffer()])),
    extension(ExtensionType.TokenGroupMember, Buffer.concat([new PublicKey(mint).toBuffer(), group.toBuffer(), memberNumber])),
  ]).toString("base64");
}

async function fixture(t: TestContext, remoteAddress = "127.0.0.1") {
  const dataDir = mkdtempSync(join(tmpdir(), "bond-seeker-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const settings = { DATA_DIR: dataDir, IDENTITY_DOMAIN: "bond.test", SOLANA_MAINNET_RPC: RPC, SERVER_SIGNING_SECRET: "" };
  for (const [name, value] of Object.entries(settings)) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  }
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const device = identity();
  const wallet = identity();
  const mint = identity().address;
  const holdings = new Map([[wallet.address, [{ mint, amount: "1" }]]]);
  const mintBytes = new Map([[mint, mintData(mint)]]);
  const upstream = { down: false, genesis: GENESIS, tokenLookups: [] as string[] };
  const tokenProgram = TOKEN_2022_PROGRAM_ID.toBase58();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, RPC);
    assert.equal(init.method, "POST");
    assert.ok(init.signal instanceof AbortSignal);
    if (upstream.down) throw new Error("private RPC diagnostic");
    const { method, id, params } = JSON.parse(init.body as string);
    let result;
    if (method === "getGenesisHash") result = upstream.genesis;
    else if (method === "getTokenAccountsByOwner") {
      const [owner, program, options] = params;
      upstream.tokenLookups.push(owner);
      assert.deepEqual(program, { programId: tokenProgram });
      // Kit omits finalized on the wire because it is the RPC server default.
      assert.equal(options.commitment ?? "finalized", "finalized");
      assert.equal(options.encoding, "jsonParsed");
      const value = (holdings.get(owner) ?? []).map(({ mint, amount }) => ({
        pubkey: mint, account: { owner: tokenProgram, data: { parsed: { info: { mint, owner, tokenAmount: { amount } } } } },
      }));
      result = { context: { slot: 123 }, value };
    } else {
      assert.equal(method, "getMultipleAccounts");
      const [mints, options] = params;
      assert.equal(options.commitment ?? "finalized", "finalized");
      assert.equal(options.encoding, "base64");
      const value = mints.map((key: string) => ({ owner: tokenProgram, data: [mintBytes.get(key), "base64"] }));
      result = { context: { slot: 123 }, value };
    }
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const app = await buildApp();
  t.after(() => app.close());
  async function challenge(member = device): Promise<SeekerChallenge> {
    const res = await app.inject({ method: "GET", url: "/v1/seeker/siws", headers: member.headers, remoteAddress });
    assert.equal(res.statusCode, 200);
    return res.json();
  }
  function post(nonce: string, signInResult: unknown, member = device, did = member.did) {
    return app.inject({ method: "POST", url: "/v1/seeker/verify", headers: member.headers, remoteAddress, payload: { nonce, signInResult, did } });
  }
  async function verifyWallet(signer = wallet) {
    const payload = await challenge();
    return post(payload.nonce, signer.signIn(payload));
  }
  return { app, device, wallet, mint, holdings, mintBytes, upstream, dataDir, challenge, post, verifyWallet,
    advance: (ms: number) => { now += ms; } };
}

function signatureValid(publicKey: string, attestation: SeekerAttestation, tamper = false): boolean {
  const { sig, ...fields } = attestation;
  const bytes = Buffer.from(JSON.stringify(fields, Object.keys(fields).sort()));
  if (tamper) bytes[bytes.indexOf("did:key")] ^= 1;
  const key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: new PublicKey(publicKey).toBuffer().toString("base64url") } });
  return verify(null, bytes, key, Buffer.from(sig, "base64url"));
}

test("a signed wallet proof earns an offline-verifiable attestation for the member", async (t) => {
  const f = await fixture(t);
  const challenge = await f.challenge();
  assert.equal(challenge.domain, "bond.test");
  assert.equal(challenge.uri, "https://bond.test");
  assert.equal(challenge.statement, "Verify Seeker ownership for Bond Markets");
  assert.match(challenge.nonce, /^[a-f0-9]{32}$/);
  assert.equal(Date.parse(challenge.expirationTime) - Date.parse(challenge.issuedAt), 600_000);
  const result = await f.post(challenge.nonce, f.wallet.signIn(challenge));
  assert.equal(result.statusCode, 200, result.json().message);
  const attestation: SeekerAttestation = result.json();
  assert.equal(attestation.did, f.device.did);
  assert.equal(attestation.wallet, f.wallet.address);
  assert.equal(attestation.sgtMint, f.mint);
  assert.equal(new Date(attestation.issuedAt).toISOString(), attestation.issuedAt);
  assert.deepEqual(f.upstream.tokenLookups, [f.wallet.address]);
  const key = (await f.app.inject({ url: "/v1/seeker/key", headers: f.device.headers })).json();
  assert.ok(signatureValid(key.publicKey, attestation));
  assert.equal(signatureValid(key.publicKey, attestation, true), false);
  assert.equal(signatureValid(f.wallet.address, attestation), false);
  assert.equal(statSync(join(f.dataDir, "seeker-signing.key")).mode & 0o777, 0o600);

  // Captured from these routes with generated test keys. Compare the changing fields by
  // type and signature while keeping names and the fixed SIWS text pinned byte for byte.
  function contract(name: string) {
    return JSON.parse(readFileSync(new URL(`../../test/contracts/seeker-${name}.json`, import.meta.url), "utf8"));
  }
  const example = contract("siws");
  assert.deepEqual({ ...challenge, nonce: example.nonce, issuedAt: example.issuedAt, expirationTime: example.expirationTime }, example);
  const sampleKey = contract("key");
  const sampleProof = contract("verify");
  assert.deepEqual(Object.keys(key).sort(), Object.keys(sampleKey).sort());
  assert.deepEqual(Object.keys(attestation).sort(), Object.keys(sampleProof).sort());
  assert.ok(signatureValid(sampleKey.publicKey, sampleProof));
});

test("only one concurrent verification can consume a nonce", async (t) => {
  const f = await fixture(t);
  const payload = await f.challenge();
  const proof = f.wallet.signIn(payload);
  const responses = await Promise.all([f.post(payload.nonce, proof), f.post(payload.nonce, proof)]);
  assert.deepEqual(responses.map((res) => res.statusCode).sort(), [200, 401]);
  assert.equal(responses.find((res) => res.statusCode === 401)!.json().code, "invalid_nonce");
  assert.deepEqual(f.upstream.tokenLookups, [f.wallet.address]);
});

test("a challenge expires at its ten-minute boundary", async (t) => {
  // This peer's rate-limit clock advances along with the nonce clock.
  const f = await fixture(t, "127.0.0.2");
  const payload = await f.challenge();
  f.advance(600_000);
  const res = await f.post(payload.nonce, f.wallet.signIn(payload));
  assert.equal(res.json().code, "expired_nonce");
  assert.deepEqual(f.upstream.tokenLookups, []);
});

test("reject another domain, an altered signed field and an incorrect signature before RPC", async (t) => {
  const f = await fixture(t);
  for (const [overrides, code] of [[{ domain: "other.test" }, "wrong_domain"], [{ uri: "https://other.test" }, "bad_signature"]] as const) {
    const issued = await f.challenge();
    const result = await f.post(issued.nonce, f.wallet.signIn({ ...issued, ...overrides }));
    assert.equal(result.json().code, code);
    assert.equal((await f.post(issued.nonce, f.wallet.signIn(issued))).json().code, "invalid_nonce");
  }
  const issued = await f.challenge();
  const proof = f.wallet.signIn(issued);
  proof.signature = identity().signIn(issued).signature;
  assert.equal((await f.post(issued.nonce, proof)).json().code, "bad_signature");
  assert.deepEqual(f.upstream.tokenLookups, []);
});

test("a nonce and attested DID both belong to the requesting device session", async (t) => {
  const f = await fixture(t);
  const other = identity();
  for (const route of ["siws", "key", "verify"]) {
    const reply = await f.app.inject({ method: route === "verify" ? "POST" : "GET", url: `/v1/seeker/${route}` });
    assert.equal(reply.statusCode, 401);
  }
  const issued = await f.challenge();
  const proof = f.wallet.signIn(issued);
  assert.equal((await f.post(issued.nonce, proof, f.device, other.did)).json().code, "wrong_device");
  assert.equal((await f.post(issued.nonce, proof, other)).json().code, "invalid_nonce");
  assert.equal((await f.post(issued.nonce, proof)).statusCode, 200);
});

test("malformed wallet output cannot reach mainnet", async (t) => {
  const f = await fixture(t);
  const issued = await f.challenge();
  const proof = f.wallet.signIn(issued);
  assert.equal((await f.post(issued.nonce, undefined)).json().code, "invalid_request");
  assert.equal((await f.post(issued.nonce, { ...proof, signature_type: "unknown" })).json().code, "invalid_request");
  assert.equal((await f.post(issued.nonce, { ...proof, address: "???" })).json().code, "invalid_sign_in_result");
  const oversized = await f.post(issued.nonce, { ...proof, signed_message: "A".repeat(4200) });
  assert.equal(oversized.statusCode, 413);
  assert.deepEqual(f.upstream.tokenLookups, []);
});

test("zero balances and mints outside the SGT group do not qualify", async (t) => {
  const f = await fixture(t);
  for (const amount of ["0", "1"]) {
    f.holdings.set(f.wallet.address, [{ mint: f.mint, amount }]);
    if (amount === "1") f.mintBytes.set(f.mint, mintData(f.mint, new PublicKey(f.wallet.address)));
    const reply = await f.verifyWallet();
    assert.equal(reply.statusCode, 403);
    assert.equal(reply.json().code, "no_sgt");
  }
});

test("a transferred claim stays with its first wallet and a second eligible mint can qualify", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.verifyWallet()).json().sgtMint, f.mint);
  assert.equal((await f.verifyWallet()).json().sgtMint, f.mint);
  const buyer = identity();
  f.holdings.delete(f.wallet.address);
  f.holdings.set(buyer.address, [{ mint: f.mint, amount: "1" }]);
  const refused = await f.verifyWallet(buyer);
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().code, "sgt_claimed");
  const next = identity().address;
  f.holdings.get(buyer.address)!.push({ mint: next, amount: "1" });
  f.mintBytes.set(next, mintData(next));
  assert.equal((await f.verifyWallet(buyer)).json().sgtMint, next);
  assert.equal((await f.verifyWallet()).json().code, "no_sgt");
});

test("RPC errors and an unexpected genesis cannot issue an attestation", async (t) => {
  const f = await fixture(t);
  f.upstream.down = true;
  const down = await f.verifyWallet();
  assert.equal(down.statusCode, 503);
  assert.equal(down.json().code, "rpc_unavailable");
  assert.doesNotMatch(down.body, /private RPC diagnostic/);
  f.upstream.down = false;
  f.upstream.genesis = f.mint;
  assert.equal((await f.verifyWallet()).json().code, "rpc_unavailable");
  assert.deepEqual(f.upstream.tokenLookups, []);
});

test("a full challenge store keeps active nonces and reclaims expired slots", () => {
  let now = 0;
  const store = new SeekerChallenges("bond.test", () => now);
  const first = store.issue("member");
  for (let i = 1; i < 4096; i++) store.issue("member");
  assert.throws(() => store.issue("member"), { code: "nonce_capacity" });
  assert.equal(store.consume(first.nonce, "member").nonce, first.nonce);
  store.issue("member");
  now += 600_000;
  assert.notEqual(store.issue("member").nonce, first.nonce);
});
