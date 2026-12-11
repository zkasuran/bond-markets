import { Buffer } from "buffer";
import vector from "../../../../server/test/contracts/call-vector.json";
import type { CallPayload } from "../../model/call";
import { buildCallMemoTransaction } from "../memo";
import { buildCallPayload, callHash, callMemo, canonicalCall } from "../payload";

const payload = vector.payload as CallPayload;

it("builds the same payload, UTF-8 canonical bytes, hash and memo as the server", () => {
  const call = buildCallPayload(payload);
  expect(call).toStrictEqual(payload);
  expect(Buffer.from(canonicalCall(call), "utf8")).toEqual(Buffer.from(vector.canonical, "utf8"));
  expect(callHash(call)).toBe(vector.hash);
  expect(callMemo(call)).toBe(vector.memo);
  const withZeros = buildCallPayload({ ...payload, entryPriceUsd: "0.189900" });
  expect(canonicalCall(withZeros)).toContain('"entryPriceUsd":"0.189900"');
  expect(callHash(withZeros)).not.toBe(vector.hash);
});

it("sets the wallet as the sole required signer and fee payer of the exact memo", () => {
  const blockhash = payload.token;
  const transaction = buildCallMemoTransaction(payload, { blockhash, lastValidBlockHeight: 123 });
  expect(transaction.feePayer?.toBase58()).toBe(payload.caller);
  expect(transaction.recentBlockhash).toBe(blockhash);
  expect(transaction.lastValidBlockHeight).toBe(123);
  expect(transaction.compileMessage().header.numRequiredSignatures).toBe(1);
  expect(transaction.instructions).toHaveLength(1);
  const [memo] = transaction.instructions;
  expect(memo.programId.toBase58()).toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
  expect(memo.keys.map((key) => [key.pubkey.toBase58(), key.isSigner])).toEqual([[payload.caller, true]]);
  expect(memo.data).toEqual(Buffer.from(vector.memo, "utf8"));
});
