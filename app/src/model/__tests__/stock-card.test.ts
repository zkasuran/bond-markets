import stocks from "../../../../server/test/contracts/market-stocks.json";
import { readMarketStocks } from "../../market/contracts";
import { comparePrices } from "../../market/format";
import { isValidPayload } from "../messages";
import { stockCardSnapshot } from "../stock-card";

const response = readMarketStocks(stocks);
const [apple, gold] = response.stocks;

it("preserves the selected Solana market and the reference unit in the receipt", () => {
  for (const asset of [apple, gold]) {
    for (const market of asset.markets) {
      const quote = stockCardSnapshot(asset, market, response);
      expect(isValidPayload("stock_card", quote)).toBe(true);
      expect(quote).toMatchObject({ id: asset.id, referencePriceUsd: null, referenceUnit: asset.referenceUnit,
        market, asOf: stocks.asOf, stale: false, attribution: stocks.attribution });
      expect(quote).not.toHaveProperty("markets");
    }
  }
});

it("rejects receipts with invalid prices, markets, units or attribution", () => {
  const quote = stockCardSnapshot(gold, gold.markets[0], response);
  for (const changed of [
    { referencePriceUsd: "-6" }, { referencePriceUsd: 100 }, { referenceUnit: "share" }, { asOf: "today" },
    { market: { ...quote.market, priceUsd: "-5" } }, { market: { ...quote.market, priceUsd: "1e9" } },
    { market: { ...quote.market, network: "other" } }, { market: { ...quote.market, address: "not a mint" } },
    { attribution: { ...quote.attribution, url: "https://example.org" } },
  ]) expect(isValidPayload("stock_card", { ...quote, ...changed })).toBe(false);
});

it("measures the signed premium against the reference and keeps missing references unknown", () => {
  expect(comparePrices("102.5", "100")).toEqual({ sign: 1, percent: "2.50" });
  expect(comparePrices("97.50", "100")).toEqual({ sign: -1, percent: "-2.50" });
  expect(comparePrices("0.00001234", "0.00001000")).toEqual({ sign: 1, percent: "23.40" });
  expect(comparePrices("100.00", "100")).toEqual({ sign: 0, percent: "0.00" });
  expect(comparePrices("9007199254740992", "9007199254740993")).toEqual({ sign: -1, percent: "-0.00" });
  expect(comparePrices(apple.markets[0].priceUsd, apple.referencePriceUsd)).toBeNull();
  expect(comparePrices("100", "0.00")).toBeNull();
});
