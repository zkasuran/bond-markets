import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { createMarketContractApp } from "../../test/helpers/market-contracts.js";
import { parseCandles } from "./candles.js";
import type { OhlcvResponse, PriceAt } from "./history.js";
import type { MarketTokenResponse } from "./types.js";

const { jup, bonk } = COINGECKO_MINTS;
const pool = "C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg";
const tokenUrl = `/v1/market/token/${jup}`;
const chartUrl = `${tokenUrl}/ohlcv`;
const priceUrl = `/v1/market/price-at?address=${jup}&ts=`;
const upstreamToken = `/onchain/networks/solana/tokens/${jup}`;
const upstreamPool = `/onchain/networks/solana/pools/${pool}`;

async function setup(t: TestContext, options?: Parameters<typeof createFakeCoingecko>[0], now?: () => number) {
  const fake = createFakeCoingecko(options);
  const app = await createMarketContractApp(fake, now);
  t.after(() => app.close());
  return { app, fake };
}

function recordedSeries(name: string) {
  return readCoingeckoFixture(name) as { data: { attributes: { ohlcv_list: number[][] } } };
}

function series(rows: unknown[], address: string = jup) {
  return { data: { type: "ohlcv_request_response", attributes: { ohlcv_list: rows } }, meta: { base: { address } } };
}

test("charts sort before taking the newest rows and separate timeframe, limit and mint in the cache", async (t) => {
  const hours = recordedSeries("token_ohlcv_hour_jup");
  hours.data.attributes.ohlcv_list.reverse();
  const { app, fake } = await setup(t, { respond: ({ path, url }) => {
    if (path !== `${upstreamToken}/ohlcv/hour`) return undefined;
    if (url.searchParams.get("aggregate") === "4") return Response.json(series([[1796990400, 4, 4, 4, 4, 40]]));
    return Response.json(hours);
  } });

  const hourly = await app.inject(`${chartUrl}?tf=1h&limit=2`);
  assert.equal(hourly.statusCode, 200);
  assert.deepEqual(hourly.json<OhlcvResponse>().candles.map(([t, , , , c]) => [t, c]), [
    [1796986800, "0.19256977435428674"], [1796990400, "0.19151507483489524"],
  ]);
  assert.equal((await app.inject(`${chartUrl}?limit=02&tf=1h`)).payload, hourly.payload);
  assert.equal(fake.calls.length, 1);
  assert.equal((await app.inject(`${chartUrl}?tf=1h&limit=1`)).json<OhlcvResponse>().candles.length, 1);
  assert.deepEqual((await app.inject(`${chartUrl}?tf=4h&limit=2`)).json<OhlcvResponse>().candles, [[1796990400, "4", "4", "4", "4", "40"]]);
  assert.equal((await app.inject(`${chartUrl}?tf=1d&limit=1000`)).json<OhlcvResponse>().candles.length, 30);
  const other = await app.inject(`/v1/market/token/${bonk}/ohlcv?tf=1h&limit=2`);
  assert.equal(other.json<OhlcvResponse>().candles.at(-1)?.[4], "0.0000018668707328577164");
  assert.deepEqual(fake.calls.map(({ path, url }) => [path.split("/").at(-1), url.searchParams.get("aggregate"), url.searchParams.get("limit")]), [
    ["hour", "1", "2"], ["hour", "1", "1"], ["hour", "4", "2"], ["day", "1", "1000"], ["hour", "1", "2"],
  ]);
});

test("an empty token chart falls back to the ranked top pool and names the mint to price", async (t) => {
  const token = readCoingeckoFixture("token_jup") as { included: unknown[] };
  token.included.reverse(); // CoinGecko ranks relationships, not the order of included resources.
  const { app, fake } = await setup(t, { respond: ({ path }) => {
    if (path === upstreamToken) return Response.json(token);
    if (path === `${upstreamToken}/ohlcv/minute`) return Response.json(series([]));
  } });
  const response = await app.inject(`${chartUrl}?tf=15m&limit=2`);
  assert.equal(response.statusCode, 200);
  const { candles } = response.json<OhlcvResponse>();
  assert.deepEqual(candles.map(([t]) => t), [1796988600, 1796990400]);
  assert.deepEqual(fake.calls.map(({ path }) => path), [`${upstreamToken}/ohlcv/minute`, upstreamToken, `${upstreamPool}/ohlcv/minute`]);
  assert.deepEqual(Object.fromEntries(fake.calls[2].url.searchParams), { aggregate: "15", limit: "2", currency: "usd", token: jup });
});

test("a card shares the hourly chart cache and carries at most 48 real closes", async (t) => {
  const capture = recordedSeries("token_ohlcv_hour_jup");
  const rows = capture.data.attributes.ohlcv_list;
  const oldest = rows.at(-1)!;
  rows.push([oldest[0] - 3600, ...oldest.slice(1)]); // Even an oversized provider page is capped.
  const { app, fake } = await setup(t, { respond: ({ path }) => path === `${upstreamToken}/ohlcv/hour` ? Response.json(capture) : undefined });
  const card = (await app.inject(tokenUrl)).json<MarketTokenResponse>();
  const chart = (await app.inject(chartUrl)).json<OhlcvResponse>();
  assert.equal(card.token.spark.length, 48);
  assert.deepEqual(card.token.spark, chart.candles.map((candle) => candle[4]));
  assert.equal(card.token.spark[0], "0.19742542685598263");
  assert.equal(card.token.spark.at(-1), "0.19151507483489524");
  assert.equal(fake.calls.filter(({ path }) => path.includes("/ohlcv/")).length, 1);
});

test("a history throttle leaves the live token card available", async (t) => {
  const { app, fake } = await setup(t);
  fake.failNext(429, { path: `${upstreamToken}/ohlcv/hour`, headers: { "retry-after": "60" } });
  const response = await app.inject(tokenUrl);
  assert.equal(response.statusCode, 200);
  const { token } = response.json<MarketTokenResponse>();
  assert.equal(token.priceUsd, "0.1915150748");
  assert.deepEqual(token.spark, []);
  assert.equal(fake.calls.length, 3);
});

test("malformed history queries and limits outside 1 through 1000 spend no upstream reads", async (t) => {
  const { app, fake } = await setup(t);
  for (const url of [
    ...["0", "1001", "-1", "1.5", "1e2", "", "2&limit=3"].map((limit) => `${chartUrl}?limit=${limit}`),
    ...["1m", "toString", "", "1h&tf=4h"].map((tf) => `${chartUrl}?tf=${tf}`),
    ...["-1", "NaN", "1.5", "1e3", "253402300800", "2026-02-30T12:00:00Z", "42&ts=43", ""].map((ts) => priceUrl + ts),
    `/v1/market/price-at?address=${jup}`, "/v1/market/price-at?ts=42", "/v1/market/token/bogus/ohlcv", "/v1/market/price-at?address=bogus&ts=42",
  ]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 400, url);
    assert.equal(response.json().error, "bad_request");
  }
  assert.equal(fake.calls.length, 0);
});

test("the price at the last second of a minute and its next boundary uses the two recorded closes", async (t) => {
  const { app, fake } = await setup(t);
  const before = await app.inject(priceUrl + "1796970119");
  assert.equal(before.statusCode, 200);
  assert.deepEqual(before.json(), { priceUsd: "0.18991829904704816", at: "2026-12-11T06:21:00.000Z", tf: "1m", poolAddress: pool });
  const next = await app.inject(priceUrl + "1796970120");
  assert.deepEqual(next.json(), { priceUsd: "0.1899278283964653", at: "2026-12-11T06:22:00.000Z", tf: "1m", poolAddress: pool });
  assert.equal((await app.inject(priceUrl + "2026-12-11T06:22:59.999Z")).payload, next.payload);
  assert.deepEqual(fake.calls.map(({ path, url }) => [path, url.searchParams.get("before_timestamp")]), [
    [upstreamToken, null], [`${upstreamPool}/ohlcv/minute`, "1796970119"], [`${upstreamPool}/ohlcv/minute`, "1796970120"],
  ]);
  assert.deepEqual(Object.fromEntries(fake.calls[1].url.searchParams), { aggregate: "1", limit: "1", currency: "usd", token: jup, before_timestamp: "1796970119" });
});

test("a missing minute uses the covering five-minute close before trying fifteen", async (t) => {
  const { app, fake } = await setup(t, { respond: ({ path, url }) => {
    if (path === `${upstreamPool}/ohlcv/minute` && url.searchParams.get("aggregate") === "5") {
      return Response.json(series([[1796970300, 1, 3, 1, 2, 4]]));
    }
  } });
  const response = await app.inject(priceUrl + "1796970440"); // 06:27:20 has no recorded minute candle.
  assert.deepEqual(response.json(), { priceUsd: "2", at: "2026-12-11T06:25:00.000Z", tf: "5m", poolAddress: pool });
  assert.deepEqual(fake.calls.slice(1).map(({ url }) => url.searchParams.get("aggregate")), ["1", "5"]);
});

test("fifteen-minute fallback uses the recorded pool close and refuses uncovered times", async (t) => {
  const { app, fake } = await setup(t);
  const response = await app.inject(priceUrl + "1796970440");
  assert.deepEqual(response.json(), { priceUsd: "0.1903309948557937", at: "2026-12-11T06:15:00.000Z", tf: "15m", poolAddress: pool });
  const gap = await app.inject(priceUrl + "1");
  assert.equal(gap.statusCode, 404);
  assert.equal(gap.json().error, "no_candle");
  assert.deepEqual(fake.calls.slice(1).map(({ url }) => [url.searchParams.get("aggregate"), url.searchParams.get("before_timestamp")]), [
    ["1", "1796970440"], ["5", "1796970440"], ["15", "1796970440"], ["1", "1"], ["5", "1"], ["15", "1"],
  ]);
  const unknown = await app.inject(`/v1/market/price-at?address=${COINGECKO_MINTS.usdc}&ts=1`);
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().error, "no_candle");
});

test("call scoring waits for the candle to close and distinguishes throttling from a missing trade", async (t) => {
  let now = Date.parse("2026-12-11T12:08:45Z");
  const { app, fake } = await setup(t, {}, () => now);
  const url = priceUrl + "2026-12-11T12:08:10Z";
  const open = await app.inject(url);
  assert.equal(open.statusCode, 404);
  assert.equal(open.json().error, "no_candle");
  assert.equal(fake.calls.length, 0);
  now = Date.parse("2026-12-11T12:09:00Z");
  fake.failNext(429, { path: `${upstreamPool}/ohlcv/minute`, headers: { "retry-after": "60" } });
  const failed = await app.inject(url);
  assert.equal(failed.statusCode, 429);
  assert.equal(fake.calls.length, 2);
  const retry = await app.inject(url);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.json<PriceAt>().priceUsd, "0.19151507483489524");
});

test("a JSON numeric close retains more digits than a double and expands scientific notation", async (t) => {
  const precise = "1.2345678901234567890123456789e-10";
  const body = JSON.stringify(series([[1796970480, "n", "n", "n", "n", "v"]]))
    .replaceAll('"n"', precise).replace('"v"', "1234567890123456789012345.01");
  const { app } = await setup(t, { respond: ({ path }) => path === `${upstreamPool}/ohlcv/minute` ? new Response(body) : undefined });
  const response = await app.inject(priceUrl + "1796970507");
  assert.equal(response.statusCode, 200);
  assert.equal(response.json<PriceAt>().priceUsd, "0.00000000012345678901234567890123456789");
});

test("malformed rows, mismatched mints and oversized series cannot become receipts", () => {
  const row = [1796970480, 1, 2, 1, 2, 3];
  for (const raw of [
    {}, series([row], bonk), series([row, row]), series(Array(1001).fill(row)), series([row.slice(0, 5)]),
    series([[1796970481, 1, 2, 1, 2, 3]]), series([["1796970480.1", 1, 2, 1, 2, 3]]),
    series([[1796970480, 1, 2, 1, 3, 4]]), series([[1796970480, 1, 2, 1, 2, -1]]),
    series([[1796970480, 1, 2, 1, 2, "1e999999999"]]), series([[1796970480, 1, 2, 1, 2, "1e-999999999"]]),
  ]) assert.throws(() => parseCandles(raw, jup, 60), { code: "upstream" });
});
