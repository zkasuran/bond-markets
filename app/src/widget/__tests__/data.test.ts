import prices from "../../../../server/test/contracts/market-prices.json";
import { readMarketPrices } from "../../market/contracts";
import { MemoryStorage } from "../../store/memory";
import { loadWidgetData, selectWidgetTokens } from "../data";
import { widgetPrices } from "../prices";

jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));

const quotes = readMarketPrices(prices);
const bonk = { address: quotes.prices[0].address, symbol: "BONK" };
const jup = { address: quotes.prices[1].address, symbol: "JUP" };
const sol = { address: "So11111111111111111111111111111111111111112", symbol: null };
const signal = new AbortController().signal;

it("uses the first four distinct mints in watchlist order", () => {
  const usdc = { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC" };
  const fifth = { address: "11111111111111111111111111111111", symbol: "FIFTH" };
  expect(selectWidgetTokens([{ address: "not a mint", symbol: "X" }, jup, jup, sol, bonk, usdc, fifth]))
    .toEqual([jup, sol, bonk, usdc]);
});

it("joins returned quotes by mint, preserves a tiny price and distinguishes missing from zero", async () => {
  const response = { ...quotes, asOf: "2026-12-11T12:12:00.000Z", stale: true };
  const fetch = jest.fn(async () => response);
  const data = await loadWidgetData(async () => ({ tokens: [jup, sol, bonk], prices: fetch }), signal);
  expect(fetch).toHaveBeenCalledWith([jup.address, sol.address, bonk.address], signal);
  expect(data).toEqual({
    status: "stale", asOf: response.asOf,
    rows: [
      { ...jup, price: "$0.19", change: "-4.67%", direction: "down" },
      { ...sol, symbol: "So11…1112", price: "N/A", change: "N/A", direction: "flat" },
      { ...bonk, price: "$0.000001867", change: "-1.09%", direction: "down" },
    ],
  });

  response.prices = [{ ...quotes.prices[0], change24hPct: "0" }, { ...quotes.prices[1], change24hPct: "4.2" }];
  const updated = await loadWidgetData(async () => ({ tokens: [jup, bonk], prices: fetch }), signal);
  expect(updated.rows.map(({ change, direction }) => [change, direction])).toEqual([["+4.20%", "up"], ["+0.00%", "flat"]]);
});

it("has setup, empty and failed reads without inventing a quote time", async () => {
  const fetch = jest.fn(async () => { throw new Error("offline"); });
  expect(await loadWidgetData(async () => null, signal)).toEqual({ status: "setup", rows: [], asOf: null });
  expect(await loadWidgetData(async () => ({ tokens: [], prices: fetch }), signal)).toEqual({ status: "empty", rows: [], asOf: null });
  expect(fetch).not.toHaveBeenCalled();
  expect(await loadWidgetData(async () => ({ tokens: [jup], prices: fetch }), signal)).toMatchObject({
    status: "error", asOf: null, rows: [{ symbol: "JUP", price: "N/A", change: "N/A" }],
  });
});

it("keeps the original data time offline and only restores quotes for this list, gateway and device", async () => {
  const storage = new MemoryStorage();
  const gateway = "https://bond.example/v1";
  const offline = async () => { throw new Error("offline"); };
  const get = (did: string, url: string) => widgetPrices(storage, did, url, offline);
  await widgetPrices(storage, "device-one", gateway, async () => quotes)([jup.address, bonk.address]);
  expect(await get("device-one", gateway)([bonk.address, sol.address]))
    .toEqual({ ...quotes, stale: true, prices: [quotes.prices[0]] });
  await expect(get("device-one", gateway)([sol.address])).rejects.toThrow("offline");
  await expect(get("device-two", gateway)([bonk.address])).rejects.toThrow("offline");
  await expect(get("device-one", "https://other.example/v1")([jup.address])).rejects.toThrow("offline");
});

it("falls back to a dated quote within the worker budget even if a request stalls during authentication", async () => {
  jest.useFakeTimers();
  try {
    const store = new MemoryStorage();
    const source = "https://bond.example/v1";
    await widgetPrices(store, "device", source, async () => quotes)([jup.address, bonk.address]);
    const abort = jest.fn();
    const refresh = widgetPrices(store, "device", source, (_addresses, signal) => {
      signal!.addEventListener("abort", abort);
      return new Promise(() => undefined);
    })([bonk.address]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await refresh).toEqual({ ...quotes, stale: true, prices: [quotes.prices[0]] });
    expect(abort).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
