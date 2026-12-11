import token from "../../../../../server/test/contracts/market-token.json";
import { cashtagQuery, parseComposerCommand } from "../composer-commands";

const mint = token.token.address;
const pool = token.token.topPool.address;
const jup = { kind: "symbol", symbol: "JUP" };

describe("room commands", () => {
  it.each<[string, unknown]>([
    [" /price $jUp  ", { kind: "price", token: jup }],
    [`/safety ${mint}`, { kind: "safety", token: { kind: "mint", address: mint } }],
    [`/price https://dexscreener.com/solana/${pool}`, { kind: "price", token: { kind: "pool", address: pool } }],
    [`/safety pump.fun/coin/${mint}`, { kind: "safety", token: { kind: "mint", address: mint } }],
    ["/CALL JUP DOWN 7D", { kind: "call", token: jup, direction: "down", horizon: "7d" }],
    ["/call\t$JUP  up 24h", { kind: "call", token: jup, direction: "up", horizon: "24h" }],
    ["/alert JUP below 0.00000000000000001230", { kind: "alert", token: jup, side: "below", price: "0.00000000000000001230" }],
    ["/alert $Jup above .25", { kind: "alert", token: jup, side: "above", price: "0.25" }],
    ["/split 500.50 inr", { kind: "split", amount: "500.50", currency: "INR" }],
    ["/pnl", { kind: "pnl" }],
  ])("parses %s", (input, expected) => expect(parseComposerCommand(input)).toEqual(expected));

  it("also accepts the phone currency", () => {
    expect(parseComposerCommand("/split 100 cad", "CAD")).toEqual({ kind: "split", amount: "100", currency: "CAD" });
  });

  it.each([
    "/", "/unknown", "/constructor", "/price", "/price $", "/price JUP now", "/safety $JUP!", "/safety $$JUP",
    `/safety https://solscan.io.example/token/${mint}`, `/safety ${mint}extra`, "/call JUP", "/call JUP up",
    "/call JUP flat 7d", "/call JUP up 2d", "/call JUP up 24h today", "/alert JUP near 1", "/alert JUP below",
    "/alert JUP below 0.000", "/alert JUP above -1", "/alert JUP above 1e8", "/alert JUP above NaN",
    `/alert JUP above ${"9".repeat(257)}`, "/split 0 USD", "/split -1 USD", "/split 4 XXX", "/split 1",
    "/split 1 INR each", "/split . EUR", "/split 2.001 USD", "/split 2.1 JPY", "/pnl another-wallet", "/price JUP\n/pnl",
  ])("gives usage for %s", (input) => expect(parseComposerCommand(input)).toMatchObject({ kind: "invalid" }));

  it.each(["", "hello", "look at /price JUP", "@scout /pnl", "https://jup.ag", "/usr/share"])(
    "keeps %s as chat", (input) => expect(parseComposerCommand(input)).toBeNull(),
  );
});

describe("cashtag autocomplete", () => {
  it.each([["$", ""], ["Check $ju", "JU"], ["/call $BonK", "BONK"], ["$JUP2", "JUP2"]])(
    "extracts %s", (input, query) => expect(cashtagQuery(input)).toBe(query),
  );
  it.each(["hello", "cost $500", "value$JU", "https://jup.ag/$JU", "$JUP ", "$cash_tag", "@scout", "$$JUP"])(
    "ignores %s", (input) => expect(cashtagQuery(input)).toBeNull(),
  );
});
