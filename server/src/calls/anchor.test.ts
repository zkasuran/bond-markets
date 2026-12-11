import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { fakeCallRpc, signedAnchor } from "../../test/helpers/fake-call-rpc.js";
import { base58Encode } from "../agent/skills.js";
import { verifyAnchor } from "./anchor.js";
import { callMemo, type CallPayload } from "./spec.js";

const endpoint = { url: "https://devnet.invalid", cluster: "devnet" as const };
const { payload } = JSON.parse(readFileSync(new URL("../../test/contracts/call-vector.json", import.meta.url), "utf8"));

test("bind the exact memo to a successful finalized transaction with the caller's fee-payer signature", async () => {
  const rpc = fakeCallRpc();
  const payer = Keypair.generate();
  const blockTime = 1796970120;
  const call: CallPayload = { ...payload, caller: payer.publicKey.toBase58(), entryAt: new Date((blockTime - 600) * 1000).toISOString() };
  const anchor = signedAnchor(call, payer);
  rpc.records.set(anchor.signature, { ...anchor, blockTime });
  assert.equal(await verifyAnchor(call, anchor.signature, endpoint, rpc.send), blockTime);
  assert.deepEqual(rpc.reads.map((r) => r.params), [
    [], [[anchor.signature], { searchTransactionHistory: true }],
    [anchor.signature, { commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0 }],
  ]);
  await assert.rejects(verifyAnchor(call, anchor.signature, { ...endpoint, cluster: "mainnet-beta" }, rpc.send), { code: "wrong_cluster" });
  for (const [options, signer, code] of [
    [{ memos: [callMemo(call) + "\0"] }, payer, "wrong_memo"],
    [{ memos: [callMemo(call), callMemo(call)] }, payer, "wrong_memo"],
    [{ program: Keypair.generate().publicKey }, payer, "wrong_memo"],
    [{}, Keypair.generate(), "wrong_signer"],
    [{ cosigner: payer }, Keypair.generate(), "wrong_signer"],
  ] as const) {
    const altered = signedAnchor(call, signer, options);
    rpc.records.set(altered.signature, { ...altered, blockTime });
    await assert.rejects(verifyAnchor(call, altered.signature, endpoint, rpc.send), { code });
  }
  // Preserve the displayed signer and memo but change the actual signature bytes.
  const bytes = Buffer.from(anchor.wire, "base64");
  bytes[1] ^= 1;
  const badSig = base58Encode(bytes.subarray(1, 65));
  rpc.records.set(badSig, { wire: bytes.toString("base64"), blockTime });
  await assert.rejects(verifyAnchor(call, badSig, endpoint, rpc.send), { code: "wrong_signer" });
  rpc.records.set(badSig, { ...anchor, blockTime });
  await assert.rejects(verifyAnchor(call, badSig, endpoint, rpc.send), { code: "wrong_signer" });

  for (const [fields, code] of [
    [{ confirmation: "confirmed" }, "not_finalized"], [{ failed: true }, "failed_transaction"],
    [{ blockTime: null }, "wrong_time"], [{ blockTime: blockTime + 1 }, "wrong_time"],
    [{ blockTime: blockTime - 1201 }, "wrong_time"],
  ] as const) {
    rpc.records.set(anchor.signature, { ...anchor, blockTime, ...fields });
    await assert.rejects(verifyAnchor(call, anchor.signature, endpoint, rpc.send), { code });
  }
});
