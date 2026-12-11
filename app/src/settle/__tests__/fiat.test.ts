import fixture from "../../../../server/test/contracts/market-fiat.json";
import { fiatToUsdcBase, isFiatAmount, quotedUsdc } from "../fiat";

const inr = { currency: "INR", rate: fixture.rates.inr.usdc, asOf: fixture.asOf, amount: "500" };

it("converts the recorded INR quote to the exact six-decimal transfer", () => {
  expect(fiatToUsdcBase(inr)).toBe(5_410_084n);
  expect(quotedUsdc(inr)).toBe("5.410084");
});

it("keeps individual micro-USDC beyond JavaScript's safe integer and rounds an exact half up", () => {
  expect(fiatToUsdcBase({ ...inr, currency: "USD", amount: "10000000000000.01", rate: fixture.rates.usd.usdc }))
    .toBe(10_002_080_432_730_017_844n);
  expect(fiatToUsdcBase({ ...inr, amount: "0.01", rate: "32.0000" })).toBe(313n);
  expect(fiatToUsdcBase({ ...inr, currency: "KWD", amount: ".001", rate: "1" })).toBe(1000n);
});

it.each([
  { amount: "1.001" }, { currency: "JPY", amount: "0.5" }, { amount: "1e3" }, { amount: "0" },
  { amount: "99999999999999999999999999999999" }, { rate: "1e2" }, { rate: "1".repeat(257) },
  { rate: "0.000" }, { rate: "-1" }, { asOf: "not a date" },
])("refuses an unusable receipt quote %j", (invalid) => {
  expect(isFiatAmount({ ...inr, ...invalid })).toBe(false);
});

it("rejects a standalone payment that rounds below one micro-USDC", () => {
  expect(() => fiatToUsdcBase({ ...inr, rate: "1000000000000000000" })).toThrow(/one USDC base unit/);
});
