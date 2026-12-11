import assert from "node:assert/strict";
import test from "node:test";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "../../test/helpers/fake-coingecko.js";
import { createMarketContractApp } from "../../test/helpers/market-contracts.js";

const { jup, sol, usdc } = COINGECKO_MINTS;
const tradesUrl = `/v1/market/token/${jup}/trades`;

test("trades are bounded, cached by mint and from its side of the swap", async (t) => {
  const fake = createFakeCoingecko();
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  const [one, two] = await Promise.all([app.inject(tradesUrl), app.inject(tradesUrl)]);
  assert.equal(one.statusCode, 200);
  assert.deepEqual(one.json(), two.json());
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].path, `/onchain/networks/solana/tokens/${jup}/trades`);
  assert.equal(fake.calls[0].url.searchParams.get("per_page"), "10");
  const { address, trades } = one.json();
  assert.equal(address, jup);
  assert.equal(trades.length, 10);
  assert.deepEqual(trades.slice(0, 3).map(({ side, volumeUsd, tradedAt }) => [side, volumeUsd, tradedAt]), [
    ["buy", "132.18610177039788581808124315755855192", "2026-12-11T12:10:18.000Z"],
    ["sell", "0.03129976642467158653486113873318007744034745686016", "2026-12-11T12:10:17.000Z"],
    ["buy", "0.03132309745240712267700979597583496", "2026-12-11T12:10:17.000Z"],
  ]);
  assert.notEqual(trades[1].id, trades[2].id); // Two trades can share a transaction signature.
  assert.equal((await app.inject("/v1/market/token/%2Ftrending_pools/trades")).statusCode, 400);
  assert.equal(fake.calls.length, 1);
});

test("trades ignore duplicates, unrelated rows and the upstream side label", async (t) => {
  const { data: [buy, sell] } = readCoingeckoFixture("token_trades_jup") as {
    data: { id: string; type: string; attributes: Record<string, unknown> }[];
  };
  const edit = (row: typeof buy, id: string, fields: Record<string, unknown>) => ({
    ...row, id, attributes: { ...row.attributes, ...fields },
  });
  const fake = createFakeCoingecko({ respond: () => Response.json({ data: [
    sell, edit(buy, buy.id, { kind: "sell" }), buy,
    edit(buy, "unrelated", { from_token_address: sol, to_token_address: usdc }),
    edit(buy, "self", { from_token_address: jup }),
    edit(buy, "anomalous", { is_anomalous: true }),
    edit(buy, "malformed", { volume_in_usd: "-1" }),
  ] }) });
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  const response = await app.inject(tradesUrl);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().trades.map(({ id, side }) => [id, side]), [[buy.id, "buy"], [sell.id, "sell"]]);
});
