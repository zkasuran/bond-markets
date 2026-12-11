import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { callsRoutes } from "../../src/calls/routes.js";
import type { CallPayload } from "../../src/calls/spec.js";
import { CoingeckoClient } from "../../src/market/client.js";
import { createMarketService } from "../../src/market/service.js";
import { fakeCallRpc } from "./fake-call-rpc.js";
import { createFakeCoingecko } from "./fake-coingecko.js";
import { CONTRACT_TIME } from "./market-contracts.js";

export const vector = JSON.parse(readFileSync(new URL("../contracts/call-vector.json", import.meta.url), "utf8"));

export async function callsHarness(dataDir: string, options: Parameters<typeof callsRoutes>[1] = {}) {
  const fake = createFakeCoingecko();
  const rpc = fakeCallRpc();
  const client = new CoingeckoClient({ apiKey: randomUUID(), fetch: fake.fetch });
  const now = options.now ?? (() => CONTRACT_TIME);
  const market = createMarketService({ client, now });
  const app = Fastify();
  await app.register(callsRoutes, { dataDir, market, send: rpc.send, now, ...options });
  const post = (body: object) => app.inject({ method: "POST", url: "/v1/calls/verify", payload: body });
  return { app, rpc, fake, post };
}

/** Public wire bytes from two locally signed test transactions. Price data comes from the Coingecko recordings. */
export async function captureCallContracts(dataDir: string) {
  const anchors: { call?: CallPayload; signature: string; wire: string; blockTime: number }[] = JSON.parse(
    readFileSync(new URL("../fixtures/call-anchors.json", import.meta.url), "utf8"));
  const { app, rpc, post } = await callsHarness(dataDir);
  try {
    const verified = [];
    for (const anchor of anchors) {
      rpc.records.set(anchor.signature, anchor);
      const response = await post({ call: anchor.call ?? vector.payload, signature: anchor.signature, cluster: "devnet" });
      assert.equal(response.statusCode, 200, response.payload);
      verified.push(response.json());
    }
    const query = `?room=${encodeURIComponent(vector.payload.room)}`;
    const calls = await app.inject(`/v1/calls${query}`);
    const board = await app.inject(`/v1/calls/leaderboard${query}`);
    assert.equal(calls.statusCode, 200, calls.payload);
    assert.equal(board.statusCode, 200, board.payload);
    return { "calls-verify": verified[0], calls: calls.json(), "calls-leaderboard": board.json() };
  } finally {
    await app.close();
  }
}
