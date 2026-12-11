import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket, { WebSocketServer, type ServerOptions } from "ws";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { CONTRACT_TIME } from "../../test/helpers/market-contracts.js";
import { base58Encode } from "../agent/skills.js";
import { config } from "../config.js";
import { buildApp } from "../index.js";
import { CoingeckoClient, MarketError } from "./client.js";
import { createMarketService } from "./service.js";
import { MarketPriceStream, type MarketPriceEvent } from "./stream.js";

const { jup, bonk, sol } = COINGECKO_MINTS;
const channel = '{"channel":"OnchainSimpleTokenPrice"}';
const subscribe = { command: "subscribe", identifier: channel };
const confirm = JSON.stringify({ type: "confirm_subscription", identifier: channel });
const rawPrice = { c: "G1", n: "solana", ta: jup, p: 1.234e-8, t: 1796992201 };
const price = { address: jup, priceUsd: "0.00000001234", at: "2026-12-11T12:30:01.000Z" };
const restQuote: MarketPriceEvent = JSON.parse(readFileSync(new URL("../../test/contracts/market-stream.json", import.meta.url), "utf8"));
const budget = { timeout: 20_000 };

function tokenCommand(action: "set_tokens" | "unset_tokens", ...addresses: string[]) {
  return {
    command: "message",
    identifier: channel,
    data: JSON.stringify({ "network_id:token_addresses": addresses.map((address) => `solana:${address}`), action }),
  };
}

async function until(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${description}`);
    await sleep(10);
  }
}

async function socketServer(t: TestContext, options: ServerOptions = {}) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, ...options });
  t.after(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  });
  const connections: Array<{ socket: WebSocket; commands: unknown[]; url?: string; key?: string }> = [];
  server.on("connection", (socket, request) => {
    const commands: unknown[] = [];
    connections.push({ socket, commands, url: request.url, key: String(request.headers["x-cg-pro-api-key"] ?? "") });
    socket.on("message", (data) => { commands.push(JSON.parse(data.toString())); });
    socket.send(JSON.stringify({ code: 3000, message: "Connection established", uuid: "test-session" }));
    socket.send(JSON.stringify({ type: "welcome", sid: "test-session" }));
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { url: `ws://127.0.0.1:${address.port}/v1`, connections };
}

function restClient(fake: ReturnType<typeof createFakeCoingecko>) {
  return new CoingeckoClient({ apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: fake.fetch });
}

test("readers share one G1 subscription and the last reader unsets the token", budget, async (t) => {
  const fakeSocket = await socketServer(t);
  const fakeRest = createFakeCoingecko();
  const apiKey = randomUUID();
  const client = restClient(fakeRest);
  const stream = new MarketPriceStream(createMarketService({ client }).prices, { apiKey, url: fakeSocket.url, metrics: client.metrics });
  t.after(() => stream.close());
  const first: MarketPriceEvent[] = [];
  const second: MarketPriceEvent[] = [];
  const releaseFirst = stream.subscribe([jup, jup], (event) => first.push(event));
  await until(() => fakeSocket.connections[0]?.commands.length >= 1, "G1 subscribe command");
  const { socket, commands, key, url } = fakeSocket.connections[0];
  assert.ok(key === apiKey && url === "/v1", "the key is sent only in the upgrade header");

  const pong = once(socket, "pong");
  socket.ping("coingecko-heartbeat");
  assert.equal((await pong)[0].toString(), "coingecko-heartbeat");
  assert.deepEqual(commands, [subscribe]);
  socket.send(confirm);
  await until(() => commands.length >= 2, "first token subscription");

  const releaseSecond = stream.subscribe([jup, bonk], (event) => second.push(event));
  await until(() => commands.length >= 3, "second reader's distinct token");
  assert.deepEqual(commands, [subscribe, tokenCommand("set_tokens", jup), tokenCommand("set_tokens", bonk)]);
  for (const frame of ["not JSON", { ...rawPrice, n: "eth" }, { ...rawPrice, p: null }, { ...rawPrice, t: 1e30 }, { ...rawPrice, ta: sol }, rawPrice]) {
    socket.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }
  await until(() => second.length >= 1, "valid tick fanned out to both readers");
  assert.deepEqual(first, [price]);
  assert.deepEqual(second, [price]);

  releaseFirst();
  releaseFirst();
  socket.send(JSON.stringify({ ...rawPrice, p: 2 }));
  await until(() => second.length >= 2, "delivery to remaining reader");
  assert.deepEqual(first, [price]);
  assert.deepEqual(second[1], { ...price, priceUsd: "2" });
  releaseSecond();
  await until(() => commands.length >= 4, "last reader's unset command");
  assert.deepEqual(commands.slice(3), [tokenCommand("unset_tokens", jup, bonk)]);
  assert.equal(fakeSocket.connections.length, 1);
  assert.equal(fakeRest.calls.length, 0);
  // Three connection/subscription responses, six test messages and one more tick. Neither fanout nor ping/pong is a response.
  const { day } = client.metrics.snapshot();
  assert.equal(day.websocketMessages, 10);
  assert.equal(day.estimatedCredits, 1);
});

test("missing pongs start REST polling and reconnect with just the still-watched tokens", budget, async (t) => {
  const fakeSocket = await socketServer(t, { autoPong: false });
  const fakeRest = createFakeCoingecko();
  const market = createMarketService({ client: restClient(fakeRest), now: () => CONTRACT_TIME });
  const stream = new MarketPriceStream(market.prices, {
    apiKey: randomUUID(), url: fakeSocket.url, retryBaseMs: 50, pingIntervalMs: 750,
  });
  t.after(() => stream.close());
  const events: MarketPriceEvent[] = [];
  stream.subscribe([jup], (event) => events.push(event));
  const releaseBonk = stream.subscribe([bonk], () => undefined);
  await until(() => fakeSocket.connections[0]?.commands.length >= 1, "initial channel subscription");
  const first = fakeSocket.connections[0];
  first.socket.send(confirm);
  await until(() => first.commands.length >= 2, "initial tokens");
  assert.deepEqual(first.commands, [subscribe, tokenCommand("set_tokens", jup, bonk)]);

  await until(() => events.length >= 1, "REST quote during WebSocket outage");
  assert.deepEqual(events, [restQuote]);
  assert.equal(fakeRest.calls.length, 1);
  assert.match(fakeRest.calls[0].path, /\/onchain\/simple\/networks\/solana\/token_price\//);
  releaseBonk();
  await until(() => fakeSocket.connections[1]?.commands.length >= 1, "reconnected channel subscription");
  const second = fakeSocket.connections[1];
  second.socket.on("ping", (data) => second.socket.pong(data));
  second.socket.send(confirm);
  await until(() => second.commands.length >= 2, "reconnected tokens");
  assert.deepEqual(second.commands, [subscribe, tokenCommand("set_tokens", jup)]);
  second.socket.send(JSON.stringify(rawPrice));
  await until(() => events.length >= 2, "first live price after reconnect");
  assert.deepEqual(events, [restQuote, price]);
});

test("the socket admits at most 100 unique mints without dropping existing readers", budget, async (t) => {
  const fakeSocket = await socketServer(t);
  const fakeRest = createFakeCoingecko();
  const stream = new MarketPriceStream(createMarketService({ client: restClient(fakeRest) }).prices, {
    apiKey: randomUUID(), url: fakeSocket.url,
  });
  t.after(() => stream.close());
  const mints = Array.from({ length: 101 }, (_, i) => base58Encode(Buffer.alloc(32, i + 1)));
  const active = mints.slice(0, 100);
  const release = stream.subscribe(active, () => undefined);
  const releaseOverlap = stream.subscribe([active[0]], () => undefined);
  assert.throws(() => stream.subscribe([active[0], mints[100]], () => undefined),
    (error) => error instanceof MarketError && error.code === "rate_limited");
  await until(() => fakeSocket.connections[0]?.commands.length >= 1, "G1 channel subscription");
  const { socket, commands } = fakeSocket.connections[0];
  socket.send(confirm);
  await until(() => commands.length >= 2, "100 unique token subscriptions");
  release();
  stream.subscribe([mints[100]], () => undefined);
  releaseOverlap();
  await until(() => commands.length >= 5, "freed capacity reused");
  assert.deepEqual(commands, [
    subscribe, tokenCommand("set_tokens", ...active), tokenCommand("unset_tokens", ...active.slice(1)),
    tokenCommand("set_tokens", mints[100]), tokenCommand("unset_tokens", active[0]),
  ]);
});

test("fallback refreshes prices in batches that fit the J02 route", budget, async (t) => {
  const fakeRest = createFakeCoingecko();
  let now = CONTRACT_TIME;
  const market = createMarketService({ client: restClient(fakeRest), now: () => now });
  const stream = new MarketPriceStream(market.prices, { apiKey: "", pollIntervalMs: 50 });
  t.after(() => stream.close());
  const others = Array.from({ length: 99 }, (_, i) => base58Encode(Buffer.alloc(32, i + 1)));
  const events: MarketPriceEvent[] = [];
  stream.subscribe([jup, ...others], (event) => events.push(event));
  await until(() => events.length >= 1, "initial fallback price");
  assert.deepEqual(events[0], restQuote);
  assert.deepEqual(fakeRest.calls.map(({ path }) => path.split("/").at(-1)?.split(",").length), [30, 30, 30, 10]);

  now += 15_001;
  const refreshedAt = new Date(now).toISOString();
  await until(() => events.some(({ at }) => at === refreshedAt), "refreshed fallback price");
  assert.deepEqual(events.at(-1), { ...restQuote, at: refreshedAt });
  assert.equal(fakeRest.calls.length, 8);
});

function sseReader(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decode = new TextDecoder();
  let pending = "";
  return async () => {
    while (!pending.includes("\n\n")) {
      const chunk = await reader.read();
      assert.ok(!chunk.done, "SSE closed before the next frame");
      pending += decode.decode(chunk.value, { stream: true });
    }
    const end = pending.indexOf("\n\n") + 2;
    const frame = pending.slice(0, end);
    pending = pending.slice(end);
    return frame;
  };
}

test("SSE keeps the connection alive and delivers the recorded quote when the WebSocket plan is refused", budget, async (t) => {
  let upgrades = 0;
  const upstream = await socketServer(t, { verifyClient: (_info, done) => { upgrades += 1; done(false, 403); } });
  const release = Promise.withResolvers<void>();
  const fakeRest = createFakeCoingecko({ beforeResponse: () => release.promise });
  const original = config.bondBearer;
  config.bondBearer = randomUUID();
  t.after(() => { config.bondBearer = original; });
  const app = await buildApp({ market: {
    client: restClient(fakeRest), now: () => CONTRACT_TIME,
    stream: { apiKey: randomUUID(), url: upstream.url, keepAliveMs: 35 },
  } });
  t.after(async () => { release.resolve(); await app.close(); });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const authorization = `Bearer ${config.bondBearer}`;
  const response = await fetch(`${origin}/v1/market/stream?addresses=${jup}`, {
    headers: { authorization }, signal: AbortSignal.timeout(12_000),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store, no-transform");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  assert.ok(response.body);
  const reader = response.body.getReader();
  const next = sseReader(reader);
  assert.equal(await next(), ": connected\n\n");
  assert.equal(await next(), ": keep-alive\n\n");
  await until(() => fakeRest.calls.length >= 1, "fallback price request");
  release.resolve();
  let frame = await next();
  while (frame === ": keep-alive\n\n") frame = await next();
  assert.equal(frame, `event: price\ndata: ${JSON.stringify(restQuote)}\n\n`);
  assert.equal(upgrades, 1);
  assert.equal(fakeRest.calls.length, 1);
  await app.close();
});
