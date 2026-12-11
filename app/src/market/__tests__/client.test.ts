import prices from "../../../../server/test/contracts/market-prices.json";
import token from "../../../../server/test/contracts/market-token.json";
import search from "../../../../server/test/contracts/market-search.json";
import ohlcv from "../../../../server/test/contracts/market-ohlcv.json";
import trades from "../../../../server/test/contracts/market-trades.json";
import priceAt from "../../../../server/test/contracts/market-price-at.json";
import safety from "../../../../server/test/contracts/market-safety.json";
import walletPnl from "../../../../server/test/contracts/market-wallet-pnl.json";
import trending from "../../../../server/test/contracts/market-trending.json";
import newPools from "../../../../server/test/contracts/market-new.json";
import screen from "../../../../server/test/contracts/market-screen.json";
import stocks from "../../../../server/test/contracts/market-stocks.json";
import streamPrice from "../../../../server/test/contracts/market-stream.json";
import fiat from "../../../../server/test/contracts/market-fiat.json";
import { setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { generateKeypair } from "../../identity/keys";
import { isOffline } from "../../utils/network-state";
import { createMarketClient } from "../client";

jest.mock("../../utils/network-state", () => ({ isOffline: jest.fn(() => false) }));

const BASE = "https://bond.example/v1";
const mint = token.token.address;
const pool = token.token.topPool.address;
const otherMint = safety.address;
const priceMints = prices.prices.map(({ address }) => address);
const quoteTime = 1796970507;

function fakeGateway(serveMarket: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { path: string; auth: string | null }[] = [];
  let minted = 0;
  setFetchImpl(async (url, init) => {
    expect(url.startsWith(`${BASE}/`)).toBe(true);
    const path = url.slice(BASE.length + 1);
    if (path === "session/challenge") return Response.json({ challenge: "market-test" });
    if (path === "session") {
      minted += 1;
      return Response.json({ token: `test-session-${minted}`, expiresAt: Date.now() + 3_600_000 });
    }
    calls.push({ path, auth: new Headers(init?.headers).get("authorization") });
    return serveMarket(path, init ?? {});
  });
  return { client: createMarketClient({ baseUrl: BASE, signer: generateKeypair() }), calls, minted: () => minted };
}

beforeEach(() => {
  invalidateSession();
  jest.mocked(isOffline).mockReturnValue(false);
});
afterEach(() => {
  setFetchImpl(null);
  jest.useRealTimers();
});

it("looks up the selected fiat per USDC and takes the market time rather than the fetch time", async () => {
  const { client, calls } = fakeGateway(() => Response.json(fiat));
  await expect(client.fiat("INR")).resolves.toEqual({
    currency: "INR", rate: fiat.rates.inr.usdc, asOf: fiat.asOf, stale: false,
  });
  expect(calls[0].path).toBe("market/fiat?currencies=inr");
  await expect(client.fiat("JPY")).rejects.toMatchObject({ code: "bad_response" });
  await expect(client.fiat("inr&x")).rejects.toMatchObject({ code: "bad_request" });
});

it("requests every market route with a shared device session and preserves every contract field", async () => {
  const responses = {
    [`market/prices?addresses=${priceMints.join(",")}`]: prices,
    [`market/token/${mint}`]: token,
    [`market/token/${mint}/ohlcv?tf=1h&limit=3`]: ohlcv,
    [`market/token/${mint}/trades`]: trades,
    [`market/price-at?address=${mint}&ts=${quoteTime}`]: priceAt,
    "market/search?q=JUP": search,
    [`market/token/${otherMint}/safety`]: safety,
    [`market/wallet/${walletPnl.address}/pnl`]: walletPnl,
    "market/trending": trending,
    "market/new": newPools,
    "market/screen?preset=big_volume": screen,
    "market/stocks": stocks,
  };
  const { client, calls, minted } = fakeGateway((path, init) => {
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).get("accept")).toBe("application/json");
    expect(path in responses).toBe(true);
    return Response.json(responses[path]);
  });
  const received = await Promise.all([
    client.prices([mint, ...[...priceMints].reverse()]), client.token(mint),
    client.ohlcv(mint, "1h", 3), client.trades(mint), client.priceAt(mint, new Date(quoteTime * 1_000).toISOString()), client.search(" $JUP "),
    client.safety(otherMint), client.walletPnl(walletPnl.address), client.trending(), client.newPools(), client.screen("big_volume"), client.stocks(),
  ]);
  expect(received).toStrictEqual(Object.values(responses));
  expect(calls.map(({ path }) => path).sort()).toEqual(Object.keys(responses).sort());
  expect(new Set(calls.map(({ auth }) => auth))).toEqual(new Set(["Bearer test-session-1"]));
  expect(minted()).toBe(1);
});

it("rejects PnL for a different wallet", async () => {
  const { client } = fakeGateway(() => Response.json(walletPnl));
  await expect(client.walletPnl(mint)).rejects.toMatchObject({ code: "bad_response" });
});

it.each([
  { ...walletPnl, totalRealizedPnlUsd: 22 },
  { ...walletPnl, totalTokens: walletPnl.tokensRanked - 1 },
  { ...walletPnl, topTokens: walletPnl.topTokens.slice(0, 5) },
  { ...walletPnl, topTokens: walletPnl.topTokens.map(() => walletPnl.topTokens[0]) },
])("rejects malformed wallet PnL", async (response) => {
  const { client } = fakeGateway(() => Response.json(response));
  await expect(client.walletPnl(walletPnl.address)).rejects.toMatchObject({ code: "bad_response" });
});

it("rejects a history response outside the requested candle or chart window", async () => {
  const { client } = fakeGateway((path) => Response.json(path.startsWith("market/price-at") ? priceAt : ohlcv));
  await expect(client.priceAt(mint, quoteTime + 60)).rejects.toMatchObject({ code: "bad_response" });
  await expect(client.ohlcv(mint, "15m", 3)).rejects.toMatchObject({ code: "bad_response" });
  await expect(client.ohlcv(mint, "1h", 2)).rejects.toMatchObject({ code: "bad_response" });
});

it("rejects another mint's trades and repeated trade IDs", async () => {
  const wrong = fakeGateway(() => Response.json(trades));
  await expect(wrong.client.trades(otherMint)).rejects.toMatchObject({ code: "bad_response" });
  const duplicate = fakeGateway(() => Response.json({ ...trades, trades: [trades.trades[0], trades.trades[0]] }));
  await expect(duplicate.client.trades(mint)).rejects.toMatchObject({ code: "bad_response" });
});

it("resolves a pool by its address without accepting an unrelated search result", async () => {
  const { client, calls } = fakeGateway(() => Response.json(search));
  expect(await client.resolvePool(pool)).toEqual(search.results.find(({ poolAddress }) => poolAddress === pool));
  expect(await client.resolvePool(otherMint)).toBeNull();
  expect(calls.map(({ path }) => path)).toEqual([`market/search?q=${pool}`, `market/search?q=${otherMint}`]);
});

it("authenticates the SSE feed and emits only valid prices for subscribed mints", async () => {
  const { client, calls, minted } = fakeGateway((path, init) => {
    expect(path).toBe(`market/stream?addresses=${mint}`);
    const headers = new Headers(init.headers);
    expect(headers.get("accept")).toBe("text/event-stream");
    if (headers.get("authorization") === "Bearer test-session-1") return new Response(null, { status: 401 });
    const frames = [
      ": connected\n\n", "event: price\ndata: not-json\n\n",
      `event: price\ndata: ${JSON.stringify({ ...streamPrice, address: otherMint })}\n\n`,
      `event: price\ndata: ${JSON.stringify({ ...streamPrice, priceUsd: "-1" })}\n\n`,
      `event: price\r\ndata: ${JSON.stringify(streamPrice)}\r\n\r\n`,
    ];
    return new Response(frames.join(""), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  });
  const receive = jest.fn();
  await client.streamPrices([mint, mint], new AbortController().signal, receive);
  expect(receive.mock.calls).toEqual([[streamPrice]]);
  expect(calls).toHaveLength(2);
  expect(minted()).toBe(2);
});

it("cancels a stalled SSE body when its reader leaves", async () => {
  const cancelled = jest.fn();
  const controller = new AbortController();
  const reading = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    pull() { reading.resolve(); },
    cancel: cancelled,
  }, { highWaterMark: 0 });
  const { client } = fakeGateway(() => ({
    ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }), body,
  }) as Response);
  const receive = jest.fn();
  const result = client.streamPrices([mint], controller.signal, receive);
  await reading.promise;
  controller.abort();
  await result;
  expect(receive).not.toHaveBeenCalled();
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(body.locked).toBe(false);
});

it("encodes search input so a token name cannot add URL parameters", async () => {
  const { client, calls } = fakeGateway(() => Response.json(search));
  await client.search("Some Token & #name");
  expect(calls[0].path).toBe("market/search?q=Some%20Token%20%26%20%23name");
});

it("only refreshes once when an older 401 arrives after another request has refreshed", async () => {
  const release = Promise.withResolvers<void>();
  const { client, calls, minted } = fakeGateway(async (path, init) => {
    const isSafety = path.endsWith("/safety");
    if (new Headers(init.headers).get("authorization") === "Bearer test-session-1") {
      if (isSafety) await release.promise;
      return Response.json({}, { status: 401 });
    }
    return Response.json(isSafety ? safety : token);
  });
  const pending = client.safety(otherMint);
  try {
    expect(await client.token(mint)).toEqual(token);
  } finally {
    release.resolve();
  }
  expect(await pending).toEqual(safety);
  expect(minted()).toBe(2);
  expect(calls).toHaveLength(4);
});

it("stops after a repeated 401 and does not retry rate limiting", async () => {
  const denied = fakeGateway(() => Response.json({}, { status: 401 }));
  await expect(denied.client.token(mint)).rejects.toMatchObject({ code: "session", retryable: false });
  expect(denied.calls).toHaveLength(2);
  const limited = fakeGateway(() => Response.json({}, { status: 429 }));
  await expect(limited.client.token(mint)).rejects.toMatchObject({ code: "rate_limited", retryable: false });
  expect(limited.calls).toHaveLength(1);
});

it.each([new TypeError("failed to fetch"), new Response(null, { status: 502 })])(
  "reports an unreachable gateway even before the first device session exists", async (failure) => {
    const fetch = jest.fn(async () => {
      if (failure instanceof Error) throw failure;
      return failure;
    });
    setFetchImpl(fetch);
    const client = createMarketClient({ baseUrl: BASE, signer: generateKeypair() });
    await expect(client.token(mint)).rejects.toMatchObject({ code: "network", retryable: true, message: expect.stringContaining("Could not reach Bond") });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls).toEqual([[`${BASE}/session/challenge`, expect.any(Object)]]);
  },
);

it("short-circuits airplane mode before minting and keeps the original time on the next stale response", async () => {
  const cached = { ...token, stale: true };
  const { client, calls, minted } = fakeGateway(() => Response.json(cached));
  jest.mocked(isOffline).mockReturnValue(true);
  await expect(client.token(mint)).rejects.toMatchObject({ code: "offline", retryable: false, message: expect.stringContaining("airplane mode") });
  expect(minted()).toBe(0);
  expect(calls).toEqual([]);
  jest.mocked(isOffline).mockReturnValue(false);
  await expect(client.token(mint)).resolves.toStrictEqual(cached);
  expect(minted()).toBe(1);
  expect(calls).toHaveLength(1);
});

it("reports the connection loss when the phone goes offline during a market request", async () => {
  const { client } = fakeGateway(() => {
    jest.mocked(isOffline).mockReturnValue(true);
    throw new TypeError("Network request failed");
  });
  await expect(client.token(mint)).rejects.toMatchObject({ code: "offline", retryable: false });
});

it.each([
  { ...token, stale: "false" },
  { ...token, token: { ...token.token, priceUsd: Number(token.token.priceUsd) } },
  { ...token, token: { ...token.token, topPool: { ...token.token.topPool, address: "not-a-pool" } } },
  { ...token, token: { ...token.token, address: otherMint } },
  { ...token, attribution: { ...token.attribution, url: "https://elsewhere.example/" } },
])("rejects malformed or mismatched token data", async (response) => {
  const { client } = fakeGateway(() => Response.json(response));
  await expect(client.token(mint)).rejects.toMatchObject({ code: "bad_response" });
});

it("rejects a non-JSON response and caps JSON streamed without a length header", async () => {
  const nonJson = fakeGateway(() => new Response("<html>Bad gateway</html>"));
  await expect(nonJson.client.token(mint)).rejects.toMatchObject({ code: "bad_response" });
  const cancel = jest.fn();
  const large = fakeGateway(() => new Response(new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new Uint8Array((2 << 20) + 1)),
    cancel,
  }), { headers: { "content-type": "application/json" } }));
  await expect(large.client.token(mint)).rejects.toMatchObject({ code: "bad_response" });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("does not send a proof or a market request for invalid input or without a device signer", async () => {
  const fetch = jest.fn();
  setFetchImpl(fetch);
  const signer = generateKeypair();
  await expect(createMarketClient({ baseUrl: "http://bond.example/v1", signer }).trending())
    .rejects.toMatchObject({ code: "configuration" });
  await expect(createMarketClient({ baseUrl: BASE, signer: null }).trending())
    .rejects.toMatchObject({ code: "session" });
  const client = createMarketClient({ baseUrl: BASE, signer });
  await expect(client.prices([])).rejects.toMatchObject({ code: "bad_request" });
  await expect(client.token("../../new")).rejects.toMatchObject({ code: "bad_request" });
  await expect(client.walletPnl("../../new")).rejects.toMatchObject({ code: "bad_request" });
  await expect(client.search("$")).rejects.toMatchObject({ code: "bad_request" });
  expect(fetch).not.toHaveBeenCalled();
});

it("cancels the running fetch when the caller abandons it", async () => {
  const started = Promise.withResolvers<void>();
  const { client } = fakeGateway((_path, init) => new Promise((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    started.resolve();
  }));
  const controller = new AbortController();
  const pending = client.token(mint, controller.signal);
  const result = expect(pending).rejects.toMatchObject({ code: "cancelled" });
  await started.promise;
  controller.abort();
  await result;
});

it("times out a market response that stalls after the headers", async () => {
  jest.useFakeTimers();
  const reading = Promise.withResolvers<void>();
  const cancel = jest.fn();
  const body = new ReadableStream<Uint8Array>({
    pull: () => { reading.resolve(); },
    cancel,
  }, { highWaterMark: 0 });
  const response = Response.json({});
  Object.defineProperty(response, "body", { value: body });
  const { client } = fakeGateway(() => response);
  const pending = client.token(mint);
  const result = expect(pending).rejects.toMatchObject({ code: "timeout", retryable: true });
  await reading.promise;
  await jest.advanceTimersByTimeAsync(25_000);
  await result;
  expect(cancel).toHaveBeenCalledTimes(1);
});
