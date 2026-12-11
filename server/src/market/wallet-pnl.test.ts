import assert from "node:assert/strict";
import test from "node:test";
import { getBase58Decoder } from "@solana/kit";
import { COINGECKO_MINTS, createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { CONTRACT_TIME, createMarketContractApp } from "../../test/helpers/market-contracts.js";
import type { MarketWalletPnlResponse } from "./types.js";

const firstWallet = "DW4kp1UoKZgvgr8BRrgMRPWWhwvv4J4g3w4QJF6jfRPo";
const secondWallet = "7jN6hUdNBdkK12wVM2iydxx9hzsxUhUppmr99Aeu6cKb";
const walletUrl = (address: string) => `/v1/market/wallet/${address}/pnl`;

test("wallet receipts keep the two recorded wallets' totals and their ten largest moves", async (t) => {
  const fake = createFakeCoingecko();
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  const first = await app.inject(walletUrl(firstWallet));
  assert.equal(first.statusCode, 200);
  const one = first.json<MarketWalletPnlResponse>();
  assert.equal(one.address, firstWallet);
  assert.equal(one.totalTokens, 905);
  assert.equal(one.tokensRanked, 15);
  assert.equal(one.totalRealizedPnlUsd, "17594987.341557916");
  assert.equal(one.totalUnrealizedPnlUsd, "2059780.4059605608");
  assert.equal(one.topTokens.length, 10);
  assert.deepEqual(one.topTokens[0], {
    address: COINGECKO_MINTS.sol, symbol: "SOL", realizedPnlUsd: "5970434.348940779", unrealizedPnlUsd: null,
    averageBuyPriceUsd: "88.120356071225989010922557617", averageSellPriceUsd: "86.970189168982756904994404414",
  });
  const second = await app.inject(walletUrl(secondWallet));
  assert.equal(second.statusCode, 200);
  const two = second.json<MarketWalletPnlResponse>();
  assert.equal(two.totalTokens, 14_065);
  assert.equal(two.totalRealizedPnlUsd, "8673678.361937828");
  assert.equal(two.totalUnrealizedPnlUsd, "-1207685.5419156053");
  assert.deepEqual(two.topTokens.map(({ symbol }) => symbol), ["SOL", "TRUMP", "WETH", "PRIME", "SKR", "MON", "WET", "MET", "ZEC", "2Z"]);
  assert.equal(two.asOf, "2026-12-11T12:30:00.000Z");
  assert.deepEqual(fake.calls.map(({ path }) => path), [firstWallet, secondWallet].map((a) => `/onchain/wallets/${a}/pnl`));
  assert.ok(fake.calls.every(({ url }) => url.searchParams.get("networks") === "solana"));
});

// Synthetic pages exercise conditions beyond the two trimmed upstream captures.
function walletPage(rows: unknown[], count = rows.length) {
  return {
    data: {
      id: firstWallet, type: "wallet_pnl",
      attributes: {
        wallet_address: firstWallet, total_realized_pnl_usd: "0.0", total_unrealized_pnl_usd: "0.0",
        networks: count ? [{ network: "solana", tokens: count }] : [], total_tokens: count, token_stats: rows,
      },
    },
  };
}

function tokenRow(i: number) {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32BE(i, 28);
  return {
    address: getBase58Decoder().decode(bytes), symbol: `T${i}`, network: "solana", realized_pnl_usd: String(i),
    unrealized_pnl_usd: null as string | null, average_buy_price_usd: "0.1", average_sell_price_usd: "1",
  };
}

test("a loss on page two outranks a gain by one decimal place beyond double precision", async (t) => {
  const rows = Array.from({ length: 301 }, (_, i) => tokenRow(i));
  rows[0].realized_pnl_usd = "99999999999999999";
  rows[0].unrealized_pnl_usd = "-99999999999999999";
  rows[1].realized_pnl_usd = "9007199254740992.000000000000000001";
  rows[300].realized_pnl_usd = "-9007199254740992";
  rows[300].unrealized_pnl_usd = "-0.000000000000000002";
  const fake = createFakeCoingecko({ respond: ({ url }) => {
    const page = url.searchParams.get("page");
    assert.equal(url.searchParams.get("per_page"), "300");
    assert.equal(url.searchParams.get("networks"), "solana");
    return Response.json(walletPage(page === "1" ? rows.slice(0, 300) : rows.slice(300), rows.length));
  } });
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  const response = await app.inject(walletUrl(firstWallet));
  assert.equal(response.statusCode, 200);
  const wallet = response.json<MarketWalletPnlResponse>();
  assert.equal(wallet.totalTokens, 301);
  assert.equal(wallet.tokensRanked, 301);
  assert.deepEqual(wallet.topTokens.map(({ symbol }) => symbol), ["T300", "T1", "T299", "T298", "T297", "T296", "T295", "T294", "T293", "T292"]);
  assert.deepEqual(fake.calls.map(({ url }) => url.searchParams.get("page")), ["1", "2"]);
});

test("a wallet with no trades returns a timestamped receipt with zero totals", async (t) => {
  const fake = createFakeCoingecko({ respond: () => Response.json(walletPage([])) });
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  const response = await app.inject(walletUrl(firstWallet));
  assert.equal(response.statusCode, 200);
  const empty = response.json<MarketWalletPnlResponse>();
  assert.equal(empty.totalTokens, 0);
  assert.equal(empty.tokensRanked, 0);
  assert.equal(empty.totalRealizedPnlUsd, "0.0");
  assert.equal(empty.totalUnrealizedPnlUsd, "0.0");
  assert.deepEqual(empty.topTokens, []);
  assert.equal(empty.asOf, "2026-12-11T12:30:00.000Z");
  assert.equal(empty.stale, false);
});

test("a partial wallet scan cannot publish a repeated token or combine different totals", async (t) => {
  const pageOne = walletPage(Array.from({ length: 300 }, (_, i) => tokenRow(i)), 301);
  const pageTwo = walletPage([tokenRow(300)], 301);
  const fake = createFakeCoingecko({ respond: ({ url }) => Response.json(url.searchParams.get("page") === "1" ? pageOne : pageTwo) });
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  pageTwo.data.attributes.token_stats = [tokenRow(1)];
  assert.equal((await app.inject(walletUrl(firstWallet))).statusCode, 502);
  pageTwo.data.attributes.token_stats = [tokenRow(300)];
  pageTwo.data.attributes.total_realized_pnl_usd = "0.00000000000000000001";
  assert.equal((await app.inject(walletUrl(firstWallet))).statusCode, 502);
  pageTwo.data.attributes.total_realized_pnl_usd = "0.000";
  const recovered = await app.inject(walletUrl(firstWallet));
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.json().tokensRanked, 301);
  assert.equal(fake.calls.length, 6);
});

test("a missing wallet stays a 404 even when an older receipt is cached", async (t) => {
  const fake = createFakeCoingecko();
  let now = CONTRACT_TIME;
  const app = await createMarketContractApp(fake, () => now);
  t.after(() => app.close());
  assert.equal((await app.inject(walletUrl("not-a-wallet"))).statusCode, 400);
  assert.equal(fake.calls.length, 0);
  assert.equal((await app.inject(walletUrl(firstWallet))).statusCode, 200);
  now += 60_000;
  fake.failNext(404);
  const missing = await app.inject(walletUrl(firstWallet));
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(missing.json(), { error: "not_found", message: "Market data was not found." });
  assert.equal(fake.calls.length, 2);
  const restored = await app.inject(walletUrl(firstWallet));
  assert.equal(restored.statusCode, 200);
  assert.equal(restored.json().asOf, new Date(now).toISOString());
  assert.equal(fake.calls.length, 3);
});

test("mismatched wallets, other networks and malformed money cannot become PnL receipts", async (t) => {
  const row = tokenRow(1);
  const valid = walletPage([row]).data;
  const cases = [
    { ...valid, id: secondWallet },
    { ...valid, attributes: { ...valid.attributes, wallet_address: secondWallet } },
    { ...valid, attributes: { ...valid.attributes, networks: [{ network: "eth" }] } },
    { ...valid, attributes: { ...valid.attributes, total_realized_pnl_usd: null } },
    walletPage([{ ...row, network: "base" }]).data,
    walletPage([{ ...row, unrealized_pnl_usd: "NaN" }]).data,
    walletPage([{ ...row, average_sell_price_usd: "1".repeat(257) }]).data,
  ];
  let data = cases[0];
  const fake = createFakeCoingecko({ respond: () => Response.json({ data }) });
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  for (data of cases) {
    const response = await app.inject(walletUrl(firstWallet));
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, "upstream");
  }
});
