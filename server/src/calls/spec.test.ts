import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { callHash, callMemo, callSchema, canonicalCall } from "./spec.js";

const vector = JSON.parse(readFileSync(new URL("../../test/contracts/call-vector.json", import.meta.url), "utf8"));

test("the wallet and server share one UTF-8 call vector independent of key order", () => {
  const payload = callSchema.parse(Object.fromEntries(Object.entries(vector.payload).reverse()));
  assert.equal(canonicalCall(payload), vector.canonical);
  assert.equal(callHash(payload), vector.hash);
  assert.equal(callMemo(payload), vector.memo);
  assert.notEqual(callHash({ ...payload, entryPriceUsd: payload.entryPriceUsd + "0" }), vector.hash);
});

test("the hashed payload has exactly the v1 string fields and an unambiguous UTC instant", () => {
  for (const change of [
    { v: 1 }, { room: "" }, { caller: "1" }, { did: "did:key:zabc" }, { network: "devnet" },
    { token: "JUP" }, { horizon: "1d" }, { direction: "buy" }, { entryPriceUsd: 1 },
    { entryPriceUsd: "1e1" }, { entryAt: "2026-12-11T06:21:17Z" }, { entryAt: "2026-02-30T06:21:17.000Z" },
    { nonce: "1" }, { nonce: "xyfe95c8d2147b60" }, { sgtMint: vector.payload.token },
  ]) assert.equal(callSchema.safeParse({ ...vector.payload, ...change }).success, false, JSON.stringify(change));
});
