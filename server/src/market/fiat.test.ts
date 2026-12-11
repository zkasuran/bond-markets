import assert from "node:assert/strict";
import test from "node:test";
import { createFakeCoingecko } from "../../test/helpers/fake-coingecko.js";
import { CONTRACT_TIME, createMarketContractApp } from "../../test/helpers/market-contracts.js";
import type { MarketFiatResponse } from "./types.js";

const fiat = "/v1/market/fiat";

test("fiat quotes price one USDC and one SOL in just the requested currencies", async (t) => {
  const fake = createFakeCoingecko();
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  const url = `${fiat}?currencies=JPY,%20inr,Gbp,jpy`;
  const responses = await Promise.all([app.inject(url), app.inject(`${fiat}?currencies=gbp,inr,jpy`)]);
  assert.deepEqual(responses.map((response) => response.statusCode), [200, 200]);
  assert.deepEqual(responses[0].json(), responses[1].json());
  const quote = responses[0].json<MarketFiatResponse>();
  assert.deepEqual(quote.rates, {
    gbp: { usdc: "0.771629", sol: "44.39" }, inr: { usdc: "92.42", sol: "5316.38" }, jpy: { usdc: "161.17", sol: "9271.12" },
  });
  assert.equal(quote.asOf, "2026-12-11T12:10:45.000Z");
  assert.equal(quote.fetchedAt, "2026-12-11T12:30:00.000Z");
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].path, "/simple/price");
  assert.deepEqual(Object.fromEntries(fake.calls[0].url.searchParams), {
    ids: "usd-coin,solana", vs_currencies: "gbp,inr,jpy", include_last_updated_at: "true",
  });

  const defaultQuote = await app.inject(fiat);
  assert.equal(defaultQuote.statusCode, 200);
  assert.deepEqual(Object.keys(defaultQuote.json().rates).sort(), ["eur", "inr", "usd"]);
});

test("invalid fiat lists get the supported codes without an upstream read", async (t) => {
  const fake = createFakeCoingecko();
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  for (const input of ["", "inr,xyz", "btc", "usd,", "usd&currencies=eur", "__proto__", "usd,".repeat(300)]) {
    const response = await app.inject(`${fiat}?currencies=${input}`);
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, "bad_request");
    assert.match(response.json().message, /Supported fiat currencies: .*\beur\b.*\bgbp\b.*\binr\b.*\bjpy\b.*\busd\b/);
  }
  assert.equal(fake.calls.length, 0);
});

test("a receipt keeps exact numeric literals and the older asset's quote time through a failed refresh", async (t) => {
  const fake = createFakeCoingecko({ respond: () => new Response(`{
    "solana": {"eur": 1.234567890123456789e2, "last_updated_at": 1796991045},
    "usd-coin": {"eur": 9.999999999999999999e-1, "last_updated_at": 1796991041}
  }`) });
  let now = CONTRACT_TIME;
  const app = await createMarketContractApp(fake, () => now);
  t.after(() => app.close());
  const url = `${fiat}?currencies=eur`;
  const response = await app.inject(url);
  assert.equal(response.statusCode, 200);
  const fresh = response.json<MarketFiatResponse>();
  assert.deepEqual(fresh.rates.eur, { sol: "123.4567890123456789", usdc: "0.9999999999999999999" });
  assert.equal(fresh.asOf, "2026-12-11T12:10:41.000Z");
  assert.equal(fresh.stale, false);
  now += 60_000;
  fake.failNext(429, { headers: { "retry-after": "60" } });
  const cached = await app.inject(url);
  assert.equal(cached.statusCode, 200);
  assert.deepEqual(cached.json(), { ...fresh, stale: true });
  assert.equal(fake.calls.length, 2);
});

test("a missing rate, a zero price or an invalid quote time cannot become a settlement quote", async (t) => {
  let solana: Record<string, unknown> = { last_updated_at: 1796991045 };
  const fake = createFakeCoingecko({ respond: () => Response.json({ solana, "usd-coin": { usd: 0.999792, last_updated_at: 1796991045 } }) });
  const app = await createMarketContractApp(fake);
  t.after(() => app.close());
  for (solana of [{ last_updated_at: 1796991045 }, { usd: 0, last_updated_at: 1796991045 }, { usd: 57.51 }, { usd: "1e999999", last_updated_at: 1796991045 }]) {
    const response = await app.inject(`${fiat}?currencies=usd`);
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, "upstream");
  }
});
