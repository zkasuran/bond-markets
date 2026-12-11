import { getLocales } from "expo-localization";
import { formatCompactUsd, formatFiat, formatPriceUsd, formatSignedPercent } from "../format";

jest.mock("expo-localization", () => ({ getLocales: jest.fn() }));

function deviceLocale(languageTag: string, currencyCode: string | null) {
  jest.mocked(getLocales).mockImplementation(() => [
    { languageTag, currencyCode } as ReturnType<typeof getLocales>[0],
  ]);
}

beforeEach(() => deviceLocale("en-US", "USD"));

describe("market displays", () => {
  it("keeps four significant digits for sub-cent USD prices", () => {
    expect(formatPriceUsd("0.0000123456")).toBe("$0.00001235");
    expect(formatPriceUsd("0.000000000000000004")).toBe("$0.000000000000000004000");
    expect(formatPriceUsd("-0.001")).toBe("-$0.001000");
    expect(formatPriceUsd("0")).toBe("$0.00");
  });

  it("uses compact USD for large magnitudes and preserves the sign", () => {
    expect(formatCompactUsd("1156700000000")).toBe("$1.16T");
    expect(formatCompactUsd("-1250000")).toBe("-$1.25M");
    expect(formatCompactUsd("0.00123456")).toBe("$0.001235");
  });

  it("uses explicit positive and negative signs for percentage points", () => {
    expect(formatSignedPercent("12.346")).toBe("+12.35%");
    expect(formatSignedPercent("-0.49")).toBe("-0.49%");
    expect(formatSignedPercent(-0)).toBe("+0.00%");
  });

  it.each([
    ["en-US", "USD", "-$123,456.78"],
    ["en-IN", "INR", "-₹1,23,456.78"],
    ["de-DE", "EUR", "-123.456,78\u00a0€"],
  ])("uses the phone's formatting and currency for %s", (languageTag, currencyCode, expected) => {
    deviceLocale(languageTag, currencyCode);
    expect(formatFiat("-123456.78")).toBe(expected);
  });

  it("allows a currency override and passes decimal strings to Intl without rounding them first", () => {
    expect(formatFiat("1234.56", "jpy")).toBe("¥1,235");
    expect(formatFiat("9007199254740993.37")).toBe("$9,007,199,254,740,993.37");
    deviceLocale("en-US", null);
    expect(formatFiat("2.5")).toBe("$2.50");
  });

  it.each([null, "", "0x12", "Infinity", "5.40\n", NaN])("treats %s as unavailable", (amount) => {
    expect(formatPriceUsd(amount)).toBe("N/A");
    expect(formatCompactUsd(amount)).toBe("N/A");
    expect(formatSignedPercent(amount)).toBe("N/A");
    expect(formatFiat(amount)).toBe("N/A");
  });
});
