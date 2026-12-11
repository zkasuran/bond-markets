import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { base58Encode } from "../../src/agent/skills.js";
import { AlertEngine } from "../../src/alerts/engine.js";
import { buildApp } from "../../src/index.js";
import { CoingeckoClient } from "../../src/market/client.js";
import { createMarketService } from "../../src/market/service.js";
import { setServerSecretForTest } from "../../src/secret.js";
import { sessionMessageBytes } from "../../src/session.js";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "./fake-coingecko.js";

const { jup } = COINGECKO_MINTS;
export const aboveJup = { room: "crew", token: jup, kind: "price_above", threshold: "0.19151507483" };

export function recordedFeed() {
  const capture = readCoingeckoFixture("simple_token_price") as { data: { attributes: Record<string, Record<string, string | null>> } };
  const { token_prices: prices, total_reserve_in_usd: liquidity } = capture.data.attributes;
  const high = prices[jup]!;
  const card = readCoingeckoFixture("token_jup") as { data: { attributes: { price_usd: string } } };
  const low = card.data.attributes.price_usd;
  prices[jup] = low;
  let clock = Date.parse("2026-12-11T12:30:00Z");
  const now = () => clock;
  const fake = createFakeCoingecko({ respond: () => Response.json(capture) });
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch, now });
  const market = createMarketService({ client, now });
  return { now, advance: (ms: number) => { clock += ms; }, prices, liquidity, high, low, fake, market };
}

export async function deviceSession(app: FastifyInstance) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const did = "did:key:z" + base58Encode(Buffer.concat([Buffer.from([0xed, 1]), raw]));
  const { challenge } = (await app.inject("/v1/session/challenge")).json();
  const signature = sign(null, sessionMessageBytes(did, challenge), privateKey).toString("base64url");
  const response = await app.inject({ method: "POST", url: "/v1/session", payload: { did, challenge, signature } });
  assert.equal(response.statusCode, 200);
  return { did, headers: { authorization: `Bearer ${response.json().token}` } };
}

/** Generate all four examples from routed responses with a repeatable agent signature and a fresh device session. */
export async function captureAlertContracts(dataDir: string): Promise<Record<string, unknown>> {
  setServerSecretForTest("Bond Alerts response contract fixture v1");
  const feed = recordedFeed();
  const alerts = new AlertEngine({ dataDir, now: feed.now, prices: feed.market.prices, newRuleId: () => "00000000-0000-4000-8000-000000000008" });
  const app = await buildApp({ alerts });
  try {
    const { headers } = await deviceSession(app);
    const create = await app.inject({ method: "POST", url: "/v1/alerts", headers, payload: aboveJup });
    assert.equal(create.statusCode, 201);
    const list = await app.inject({ url: "/v1/alerts?room=crew", headers });
    await alerts.evaluate();
    feed.advance(60_000);
    feed.prices[jup] = feed.high;
    await alerts.evaluate();
    const inbox = await app.inject({ url: "/v1/alerts/inbox?since=0", headers });
    const del = await app.inject({ method: "DELETE", url: `/v1/alerts/${create.json().rule.id}`, headers });
    for (const response of [list, inbox, del]) assert.equal(response.statusCode, 200);
    assert.equal(inbox.json().entries.length, 1);
    return { "alerts-create": create.json(), "alerts-list": list.json(), "alerts-inbox": inbox.json(), "alerts-delete": del.json() };
  } finally { await app.close(); }
}
