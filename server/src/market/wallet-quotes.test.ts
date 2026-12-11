import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { buildApp } from "../index.js";
import { config } from "../config.js";

const inputMint = "So11111111111111111111111111111111111111112";
const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const query = new URLSearchParams({ inputMint, outputMint, amount: "100000000", slippageBps: "50" });
const path = `/v1/market/jupiter/quote?${query}`;
const quote = { inputMint, outputMint, inAmount: "100000000", outAmount: "11432381", otherAmountThreshold: "11375220",
  slippageBps: 50, routePlan: [], swapMode: "ExactIn", priceImpactPct: "0.00008" };

test("wallet quotes and unsigned builds use only fixed upstream routes without device credentials", async (t) => {
  const bearer = randomBytes(32).toString("hex");
  const prior = config.bondBearer;
  config.bondBearer = bearer;
  t.after(() => { config.bondBearer = prior; });
  const app = await buildApp();
  t.after(() => app.close());
  const headers = { authorization: `Bearer ${bearer}` };
  const unsigned = { swapTransaction: "unsigned-build", lastValidBlockHeight: 100 };
  const upstream = t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), null);
    const url = new URL(input);
    assert.equal(url.origin, "https://lite-api.jup.ag");
    if (init.method === "GET") {
      assert.equal(url.pathname + url.search, `/swap/v1/quote?${query}`);
      return Response.json(quote);
    }
    assert.equal(init.method, "POST");
    assert.equal(url.pathname, "/swap/v1/swap");
    assert.deepEqual(JSON.parse(String(init.body)), { userPublicKey: inputMint, quoteResponse: quote,
      dynamicComputeUnitLimit: true, wrapAndUnwrapSol: true });
    return Response.json(unsigned);
  });
  assert.equal((await app.inject(path)).statusCode, 401);
  assert.equal((await app.inject({ url: path.replace(inputMint, "invalid"), headers })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/v1/market/jupiter/swap", headers,
    payload: { note: "x".repeat(64 * 1024) } })).statusCode, 413);
  assert.equal(upstream.mock.callCount(), 0);
  for (let i = 0; i < 2; i++) assert.deepEqual((await app.inject({ url: path, headers })).json(), quote);
  assert.equal(upstream.mock.callCount(), 1);
  const result = await app.inject({ method: "POST", url: "/v1/market/jupiter/swap", headers,
    payload: { quoteResponse: quote, userPublicKey: inputMint, wrapAndUnwrapSol: true } });
  assert.deepEqual(result.json(), unsigned);
  assert.equal(upstream.mock.callCount(), 2);
});
