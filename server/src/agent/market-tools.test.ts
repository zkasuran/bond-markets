import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { CONTRACT_TIME } from "../../test/helpers/market-contracts.js";
import { MAX_AGENT_STEPS } from "../limits.js";
import { CoingeckoClient } from "../market/client.js";
import { createMarketService } from "../market/service.js";
import type { AdapterEvent } from "./events.js";
import { streamAgent } from "./loop.js";
import { createScoutFinance } from "./market-finance.js";
import { marketTools, type CreateScoutAlert } from "./market-tools.js";
import { SCOUT_SYSTEM_PROMPT } from "./scout.js";

const jup = COINGECKO_MINTS.jup;
const cardExamples = JSON.parse(readFileSync(new URL("../../test/contracts/agent-market-cards.json", import.meta.url), "utf8"));
const walletSample = (readCoingeckoFixture("wallet_pnl_sample0") as {
  data: { id: string; attributes: { total_realized_pnl_usd: string; total_unrealized_pnl_usd: string; total_tokens: number } };
}).data;

function step(chunks: LanguageModelV4StreamPart[], reason: "stop" | "tool-calls") {
  const finish: LanguageModelV4StreamPart = {
    type: "finish",
    finishReason: { unified: reason, raw: reason },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
  };
  return { stream: simulateReadableStream({ chunks: [...chunks, finish] }) };
}

function toolStep(name: string, args: object, id = "market-call") {
  return step([{ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(args) }], "tool-calls");
}

function fixtureMarket(options?: Parameters<typeof createFakeCoingecko>[0]) {
  const upstream = createFakeCoingecko(options);
  const client = new CoingeckoClient({ apiKey: randomUUID(), baseUrl: "https://fixture.invalid/api/v3", fetch: upstream.fetch });
  const services = { client, now: () => CONTRACT_TIME };
  return { market: createMarketService(services), finance: createScoutFinance(services), upstream };
}

async function collect(turn: AsyncIterable<AdapterEvent>) {
  const events: AdapterEvent[] = [];
  for await (const event of turn) events.push(event);
  return events;
}

async function runTool(name: string, args: object, createAlert?: CreateScoutAlert, options?: Parameters<typeof fixtureMarket>[0]) {
  const { upstream, market, finance } = fixtureMarket(options);
  const model = new MockLanguageModelV4({ doStream: [
    toolStep(name, args),
    step([
      { type: "text-start", id: "answer" },
      { type: "text-delta", id: "answer", delta: "Powered by Coingecko API" },
      { type: "text-end", id: "answer" },
    ], "stop"),
  ] });
  const events = await collect(streamAgent({
    model, tools: marketTools(market, createAlert, finance), maxSteps: 2,
    messages: [{ role: "user", content: "Check the market" }],
  }));
  return { events, upstream, model };
}

function successfulResult(events: AdapterEvent[], name: string, args: object) {
  assert.deepEqual(events.map((e) => e.kind), ["turn_start", "tool_call", "tool_result", "text", "turn_end", "done"]);
  assert.deepEqual(events[1], { kind: "tool_call", id: "market-call", name, args });
  const result = events[2];
  assert.ok(result.kind === "tool_result");
  assert.equal(result.id, "market-call");
  assert.equal(result.isError, undefined);
  return result.result;
}

function contract(name: string) {
  return JSON.parse(readFileSync(new URL(`../../test/contracts/market-${name}.json`, import.meta.url), "utf8"));
}

const cases = [
  { name: "token_card", args: { address: jup }, kind: "token", expected: contract("token"), path: `/onchain/networks/solana/tokens/${jup}` },
  { name: "token_safety", args: { address: COINGECKO_MINTS.fresh }, kind: "safety", expected: contract("safety"), path: `/onchain/networks/solana/tokens/${COINGECKO_MINTS.fresh}/info` },
  { name: "price_history", args: { address: jup, tf: "1h", limit: 3 }, kind: "chart", expected: contract("ohlcv"), path: `/onchain/networks/solana/tokens/${jup}/ohlcv/hour` },
  { name: "trending_pools", args: {}, kind: "pools", expected: contract("trending"), path: "/onchain/networks/solana/trending_pools" },
  { name: "screen_pools", args: { preset: "big_volume" }, kind: "pools", expected: contract("screen"), path: "/onchain/pools/megafilter" },
];

for (const { name, args, kind, expected, path } of cases) {
  test(`${name} streams a compact ${kind} card from the recorded data`, async () => {
    const { events, upstream, model } = await runTool(name, args);
    const card = { kind, ...expected };
    if (kind === "pools") card.pools = card.pools.slice(0, 5);
    const result = successfulResult(events, name, args);
    assert.deepEqual(result, { card });
    if (name !== "screen_pools") assert.deepEqual(result, cardExamples[kind]);
    assert.ok(upstream.calls.some((call) => call.path === path));
    assert.equal(model.doStreamCalls.length, 2);
    assert.ok(model.doStreamCalls[1].prompt.some((m) => m.role === "tool"));
  });
}

test("token cards keep the market receipt when an image URL expands past the card bound", async () => {
  const raw = readCoingeckoFixture("token_jup") as { data: { attributes: { image_url: string } } };
  raw.data.attributes.image_url = `https://fixture.invalid/${"表".repeat(600)}`;
  const args = { address: jup };
  const { events } = await runTool("token_card", args, undefined, {
    respond: ({ path }) => path === `/onchain/networks/solana/tokens/${jup}` ? Response.json(raw) : undefined,
  });
  const expected = contract("token");
  expected.token.imageUrl = null;
  assert.deepEqual(successfulResult(events, "token_card", args), { card: { kind: "token", ...expected } });
});

for (const query of ["$JUP", "Jupiter", jup]) {
  test(`token_lookup streams the JUP mint for ${query}`, async () => {
    const args = { query };
    const { events, upstream } = await runTool("token_lookup", args);
    const { results, ...meta } = contract("search");
    const { matches, ...result } = successfulResult(events, "token_lookup", args) as {
      card: null; matches: Array<{ address: string; exact: boolean }>;
    };
    const match = matches.find((candidate) => candidate.address === jup);
    const token = contract("token").token;
    const recorded = query === jup ? { ...token, liquidityUsd: token.topPool.liquidityUsd }
      : results.find((row: { address: string }) => row.address === jup);
    assert.deepEqual(match, {
      address: jup, name: recorded.name, symbol: recorded.symbol, liquidityUsd: recorded.liquidityUsd,
      exact: query !== "Jupiter",
    });
    assert.equal(matches.length <= 5, true);
    if (query === jup) assert.equal(matches.length, 1);
    if (query === "$JUP") assert.equal(matches[0].exact, true);
    assert.deepEqual(result, { ...meta, card: null });
    assert.ok(upstream.calls.some((call) => call.path === "/onchain/search/pools"));
  });
}

test("wallet_pnl streams only the requested Solana wallet's PnL summary", async () => {
  const args = { address: walletSample.id };
  const { events, upstream } = await runTool("wallet_pnl", args);
  const result = successfulResult(events, "wallet_pnl", args);
  assert.deepEqual(result, cardExamples.pnl);
  assert.deepEqual(cardExamples.pnl.card.realizedPnlUsd, walletSample.attributes.total_realized_pnl_usd);
  assert.deepEqual(cardExamples.pnl.card.unrealizedPnlUsd, walletSample.attributes.total_unrealized_pnl_usd);
  assert.equal(cardExamples.pnl.card.tokenCount, walletSample.attributes.total_tokens);
  assert.ok(cardExamples.pnl.card.tokens.length <= 5);
  assert.equal(upstream.calls.length, 1);
  assert.equal(upstream.calls[0].path, `/onchain/wallets/${walletSample.id}/pnl`);
  assert.equal(upstream.calls[0].url.searchParams.get("networks"), "solana");
});

test("fiat_convert streams an exact decimal USDC quote at the recorded rate", async () => {
  const args = { currency: "inr", amount: "500" };
  const { events, upstream } = await runTool("fiat_convert", args);
  const { results: _results, ...meta } = contract("search");
  assert.deepEqual(successfulResult(events, "fiat_convert", args), {
    card: null, ...args, amountUsdc: "5.410084", fiatPerUsdc: "92.42", rateAt: "2026-12-11T12:10:45.000Z", ...meta,
  });
  assert.equal(upstream.calls.length, 1);
  assert.equal(upstream.calls[0].path, "/simple/price");
  assert.equal(upstream.calls[0].url.searchParams.get("ids"), "usd-coin");
});

test("fiat_convert preserves six decimal places above the floating-point precision boundary", async () => {
  const args = { currency: "usd", amount: "999999999999999.999999" };
  const { events } = await runTool("fiat_convert", args);
  const result = successfulResult(events, "fiat_convert", args) as { amountUsdc: string };
  assert.equal(result.amountUsdc, "1000208043273000.784162");
});

test("strict schemas reject unknown fields and malformed arguments before market calls", async () => {
  for (const [name, args] of [
    ["token_lookup", { query: "  $ " }],
    ["token_card", { address: "invalid" }],
    ["token_safety", { address: jup, network: "solana" }],
    ["price_history", { address: jup, limit: 25 }],
    ["trending_pools", { duration: "24h" }],
    ["screen_pools", { preset: "all" }],
    ["wallet_pnl", { address: walletSample.id, network: "eth" }],
    ["fiat_convert", { currency: "inr", amount: 500 }],
    ["fiat_convert", { currency: "inr", amount: "0.00" }],
    ["fiat_convert", { currency: "btc", amount: "500" }],
  ] as const) {
    const { events, upstream } = await runTool(name, args);
    assert.equal(upstream.calls.length, 0, name);
    assert.ok(events.some((e) => e.kind === "tool_result" && e.id === "market-call" && e.isError), name);
  }
});

test("set_alert streams the rule saved by its room-bound creator", async () => {
  const savedRules: object[] = [];
  const args = { address: jup, type: "move_pct", threshold: "5.25", windowMinutes: 60 };
  const { events, upstream } = await runTool("set_alert", args, async (rule) => {
    savedRules.push(rule);
    return { id: "saved-alert" };
  });
  assert.deepEqual(successfulResult(events, "set_alert", args), { card: null, alert: { id: "saved-alert", ...args } });
  assert.deepEqual(savedRules, [args]);
  assert.equal(upstream.calls.length, 0);
});

test("set_alert rejects room overrides and bad rule parameters before writing", async () => {
  let writes = 0;
  const createAlert: CreateScoutAlert = async () => {
    writes += 1;
    return { id: "unexpected" };
  };
  for (const args of [
    { address: jup, type: "price_above", threshold: "0.25", room: "other-room" },
    { address: jup, type: "price_below", threshold: "0" },
    { address: jup, type: "move_pct", threshold: "5" },
    { address: jup, type: "liquidity_drop_pct", threshold: "101" },
    { address: jup, type: "price_below", threshold: "0.25", windowMinutes: 5 },
  ]) {
    const { events } = await runTool("set_alert", args, createAlert);
    assert.ok(events.some((e) => e.kind === "tool_result" && e.id === "market-call" && e.isError));
  }
  assert.equal(writes, 0);
});

test("the loop stops Scout at Bond's hard step cap", async () => {
  const { upstream, market, finance } = fixtureMarket();
  const model = new MockLanguageModelV4({
    doStream: Array.from({ length: MAX_AGENT_STEPS + 1 }, (_, i) => toolStep("trending_pools", {}, `call-${i}`)),
  });
  const events = await collect(streamAgent({
    model, tools: marketTools(market, undefined, finance), maxSteps: MAX_AGENT_STEPS + 1,
    messages: [{ role: "user", content: "Keep checking trending pools" }],
  }));
  assert.equal(model.doStreamCalls.length, MAX_AGENT_STEPS);
  assert.equal(events.filter((e) => e.kind === "tool_result").length, MAX_AGENT_STEPS);
  assert.equal(events.at(-1)?.kind, "done");
  assert.equal(upstream.calls.length, 1);
});

test("Scout requires attribution and plain-language risk explanations and prohibits trade advice", () => {
  assert.match(SCOUT_SYSTEM_PROMPT, /Powered by Coingecko API/);
  assert.match(SCOUT_SYSTEM_PROMPT, /Explain safety findings in plain words/);
  assert.match(SCOUT_SYSTEM_PROMPT, /Never tell anyone to buy or sell/);
  assert.match(SCOUT_SYSTEM_PROMPT, /Do not recommend trades/);
  assert.match(SCOUT_SYSTEM_PROMPT, /Set an alert only when the user explicitly asks/);
});
