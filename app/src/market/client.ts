import { allowBearer, bondGatewayBaseUrl, getStreamingFetch, joinUrl } from "../bridge/net";
import { deviceSessions, DeviceSessionHttpError, SessionTransportError, type SessionSigner } from "../bridge/session";
import { parseSSE, streamBytes } from "../bridge/sse";
import { isOffline } from "../utils/network-state";
import { OFFLINE_MESSAGE } from "../utils/offline";
import {
  InvalidMarketResponse,
  MARKET_CHART_TIMEFRAMES,
  MARKET_PRICE_AT_INTERVALS,
  MARKET_SCREEN_PRESETS,
  MARKET_SPARK_POINTS,
  MAX_MARKET_CANDLES,
  MAX_PRICE_ADDRESSES,
  MAX_UNIX_SECONDS,
  readMarketFiat,
  readMarketOhlcv,
  readMarketPools,
  readMarketPriceAt,
  readMarketPriceEvent,
  readMarketPrices,
  readMarketSafety,
  readMarketScreen,
  readMarketSearch,
  readMarketStocks,
  readMarketToken,
  readMarketTrades,
  readWalletPnlSnapshot,
  type MarketChartTimeframe,
  type MarketPriceEvent,
  type MarketScreenPreset,
} from "./contracts";
import { isSolanaAddress } from "./reference";

const REQUEST_TIMEOUT_MS = 25_000;
// Wallet rankings can page through Coingecko for up to 60 seconds on the server.
const WALLET_PNL_TIMEOUT_MS = 75_000;
const STREAM_INACTIVITY_MS = 45_000;
const STREAM_EVENT_LIMITS = { maxBufferLen: 8_192, maxEventLen: 1_024, maxDataLines: 4 };
const MAX_RESPONSE_BYTES = 2 << 20;
const MAX_SEARCH_LENGTH = 100;
const ERROR_MESSAGES = {
  configuration: "Check the Bond server address and try again.",
  session: "Could not open a Bond session. Try again once Bond is ready.",
  bad_request: "Check the market request and try again.",
  not_found: "Market data was not found. Check the token and try again.",
  no_candle: "No price was found at that time. Try another time.",
  rate_limited: "Market data is rate limited. Try again shortly.",
  upstream: "Market data is temporarily unavailable. Try again shortly.",
  timeout: "Market data took too long. Try again shortly.",
  network: "Could not reach Bond. If airplane mode is on, turn it off. Check your connection then try again.",
  offline: OFFLINE_MESSAGE,
  bad_response: "Bond returned unreadable market data. Try again shortly.",
  cancelled: "Market request cancelled.",
};

type MarketErrorCode = keyof typeof ERROR_MESSAGES;
const STATUS_ERRORS: Partial<Record<number, MarketErrorCode>> = {
  400: "bad_request", 401: "session", 404: "not_found", 429: "rate_limited", 504: "timeout",
};

export class MarketClientError extends Error {
  constructor(readonly code: MarketErrorCode, message = ERROR_MESSAGES[code]) {
    super(message);
    this.name = "MarketClientError";
  }

  get retryable(): boolean {
    return this.code === "upstream" || this.code === "timeout" || this.code === "network";
  }
}

function marketFailure(error: unknown, interrupted: boolean): MarketClientError {
  if (isOffline()) return new MarketClientError("offline");
  if (interrupted) return new MarketClientError("timeout");
  if (error instanceof MarketClientError) return error;
  if (error instanceof DeviceSessionHttpError) {
    const { status } = error;
    if (status >= 500) return new MarketClientError(status === 504 ? "timeout" : "network");
    return new MarketClientError(status === 429 ? "rate_limited" : "session");
  }
  if (error instanceof SyntaxError) return new MarketClientError("session");
  return new MarketClientError(error instanceof InvalidMarketResponse ? "bad_response" : "network");
}

function cancelBody(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null): void {
  if (body) void body.cancel().catch(() => undefined);
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const { body } = response;
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (!body || type !== "application/json") {
    cancelBody(body);
    throw new InvalidMarketResponse();
  }
  const reader = body.getReader();
  const cancel = () => cancelBody(reader);
  signal.addEventListener("abort", cancel, { once: true });
  const utf8 = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      if (signal.aborted) throw new MarketClientError("cancelled");
      const chunk = await reader.read();
      if (signal.aborted) throw new MarketClientError("cancelled");
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new InvalidMarketResponse();
      text += utf8.decode(chunk.value, { stream: true });
    }
    try {
      return JSON.parse(text + utf8.decode()) as unknown;
    } catch {
      throw new InvalidMarketResponse();
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

export function normalizePriceAddresses(addresses: readonly string[]): string[] {
  return [...new Set(addresses)].sort();
}

export function normalizeSearchTerm(query: string): string {
  return query.trim().replace(/^\$/, "").trim().replace(/\s+/gu, " ");
}

/** As on the server, historical lookups are keyed on an integer Unix second. */
export function marketUnixSeconds(value: string | number): number | null {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    const ms = Date.parse(value);
    if (ms >= 0 && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19)) return Math.floor(ms / 1_000);
  }
  const seconds = typeof value === "string" && /^\d{1,12}$/.test(value) && value === value.trim() ? Number(value) : value;
  return typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= MAX_UNIX_SECONDS
    ? seconds : null;
}

function checkedAddress(address: string): string {
  if (!isSolanaAddress(address)) throw new MarketClientError("bad_request");
  return address;
}

function checkedPriceAddresses(addresses: readonly string[]): string[] {
  const sorted = normalizePriceAddresses(addresses);
  if (!sorted.length || sorted.length > MAX_PRICE_ADDRESSES) throw new MarketClientError("bad_request");
  sorted.forEach(checkedAddress);
  return sorted;
}

interface MarketClientOptions {
  signer: SessionSigner | null;
  sessions?: Pick<typeof deviceSessions, "requestSessionToken" | "invalidateSession">;
  /** Bond's /v1 API root. Defaults to the same gateway used by the built-in bridge. */
  baseUrl?: string;
}

/** Bounded reads from the first-party API using the device session. */
export function createBondReader({ signer, baseUrl = bondGatewayBaseUrl(), sessions = deviceSessions }: MarketClientOptions) {
  const gateway = baseUrl.trim().replace(/\/+$/, "");

  async function request(path: string, accept: string, signal: AbortSignal): Promise<Response> {
    if (!/^https?:\/\/[^/\\@?#\s]+(?:\/[^\\@?#\s]*)?\/v1$/i.test(gateway) || !allowBearer(gateway)) {
      throw new MarketClientError("configuration");
    }
    function checkConnection() {
      if (signal.aborted) throw new MarketClientError("cancelled");
      if (isOffline()) throw new MarketClientError("offline");
    }
    const send = async (token?: string) => {
      checkConnection();
      if (!token) throw new MarketClientError("session");
      return getStreamingFetch()(joinUrl(gateway, path), {
        method: "GET",
        headers: { accept, authorization: `Bearer ${token}` },
        signal,
      });
    };

    async function authenticate() {
      checkConnection();
      try {
        return await sessions.requestSessionToken(gateway, signer);
      } catch (error) {
        if (error instanceof DeviceSessionHttpError) throw marketFailure(error, signal.aborted);
        throw new MarketClientError(error instanceof SessionTransportError ? "network" : "session");
      }
    }
    let token = await authenticate();
    let response = await send(token);
    if (response.status === 401) {
      cancelBody(response.body);
      await sessions.invalidateSession(token);
      token = await authenticate();
      response = await send(token);
    }
    if (!response.ok || signal.aborted) {
      cancelBody(response.body);
      if (signal.aborted) throw new MarketClientError("cancelled");
      if (response.status === 401) await sessions.invalidateSession(token);
      throw new MarketClientError(STATUS_ERRORS[response.status] ?? "upstream");
    }
    return response;
  }

  async function get<T>(path: string, read: (value: unknown) => T, signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (signal?.aborted) throw new MarketClientError("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
      const response = await request(path, "application/json", controller.signal);
      return read(await readJson(response, controller.signal));
    } catch (error) {
      if (signal?.aborted) throw new MarketClientError("cancelled");
      throw marketFailure(error, controller.signal.aborted);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  return { get, request };
}

export function createMarketClient(options: MarketClientOptions) {
  const reader = createBondReader(options);
  function get<T>(path: string, read: (value: unknown) => T, signal?: AbortSignal, timeoutMs?: number) {
    return reader.get(`market/${path}`, read, signal, timeoutMs);
  }

  async function streamPrices(
    addresses: readonly string[], signal: AbortSignal, onPrice: (event: MarketPriceEvent) => void,
  ): Promise<void> {
    const sorted = checkedPriceAddresses(addresses);
    if (signal.aborted) return;
    const requested = new Set(sorted);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
    try {
      const response = await reader.request(`market/stream?addresses=${sorted.join(",")}`, "text/event-stream", controller.signal);
      clearTimeout(timer);
      const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      if (!response.body || type !== "text/event-stream") {
        cancelBody(response.body);
        throw new MarketClientError("bad_response");
      }
      const chunks = streamBytes(response.body, { inactivityMs: STREAM_INACTIVITY_MS, signal: controller.signal });
      for await (const frame of parseSSE(chunks, STREAM_EVENT_LIMITS)) {
        if (signal.aborted) break;
        if (frame.event !== "price") continue;
        let event: MarketPriceEvent;
        try {
          event = readMarketPriceEvent(JSON.parse(frame.data));
        } catch {
          continue;
        }
        if (requested.has(event.address) && !event.priceUsd.startsWith("-") && new Date(event.at).toISOString() === event.at) {
          onPrice(event);
        }
      }
    } catch (error) {
      if (!signal.aborted) throw marketFailure(error, controller.signal.aborted);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  async function search(query: string, signal?: AbortSignal) {
    const term = normalizeSearchTerm(query);
    if (!term || term.length > MAX_SEARCH_LENGTH || /\p{Cc}/u.test(term)) throw new MarketClientError("bad_request");
    let encoded: string;
    try {
      encoded = encodeURIComponent(term);
    } catch {
      throw new MarketClientError("bad_request");
    }
    return get(`search?q=${encoded}`, readMarketSearch, signal);
  }

  return {
    async fiat(currency: string, signal?: AbortSignal) {
      if (currency.length !== 3 || !/^[a-z]{3}$/i.test(currency)) throw new MarketClientError("bad_request");
      return get(`fiat?currencies=${currency.toLowerCase()}`, (value) => readMarketFiat(currency, value), signal);
    },

    async prices(addresses: readonly string[], signal?: AbortSignal) {
      const sorted = checkedPriceAddresses(addresses);
      const result = await get(`prices?addresses=${sorted.join(",")}`, readMarketPrices, signal);
      const seen = new Set(result.prices.map(({ address }) => address));
      if (seen.size !== result.prices.length || [...seen].some((address) => !sorted.includes(address))) {
        throw new MarketClientError("bad_response");
      }
      return result;
    },

    streamPrices,

    async token(address: string, signal?: AbortSignal) {
      const result = await get(`token/${checkedAddress(address)}`, readMarketToken, signal);
      if (result.token.address !== address) throw new MarketClientError("bad_response");
      return result;
    },

    async ohlcv(address: string, timeframe: MarketChartTimeframe = "1h", limit = MARKET_SPARK_POINTS, signal?: AbortSignal) {
      if (!MARKET_CHART_TIMEFRAMES.includes(timeframe) || !Number.isInteger(limit) || limit < 1 || limit > MAX_MARKET_CANDLES) {
        throw new MarketClientError("bad_request");
      }
      const result = await get(`token/${checkedAddress(address)}/ohlcv?tf=${timeframe}&limit=${limit}`, readMarketOhlcv, signal);
      if (result.address !== address || result.tf !== timeframe || result.candles.length > limit) {
        throw new MarketClientError("bad_response");
      }
      return result;
    },

    async trades(address: string, signal?: AbortSignal) {
      const result = await get(`token/${checkedAddress(address)}/trades`, readMarketTrades, signal);
      const ids = new Set(result.trades.map((trade) => trade.id));
      if (result.address !== address || ids.size !== result.trades.length) throw new MarketClientError("bad_response");
      return result;
    },

    async priceAt(address: string, timestamp: number | string, signal?: AbortSignal) {
      const seconds = marketUnixSeconds(timestamp);
      if (seconds === null) throw new MarketClientError("bad_request");
      const result = await get(`price-at?address=${checkedAddress(address)}&ts=${seconds}`, readMarketPriceAt, signal)
        .catch((error: unknown) => {
          if (error instanceof MarketClientError && error.code === "not_found") throw new MarketClientError("no_candle");
          throw error;
        });
      const interval = MARKET_PRICE_AT_INTERVALS[result.tf];
      if (Date.parse(result.at) !== (seconds - seconds % interval) * 1_000) throw new MarketClientError("bad_response");
      return result;
    },

    async safety(address: string, signal?: AbortSignal) {
      const result = await get(`token/${checkedAddress(address)}/safety`, readMarketSafety, signal);
      if (result.address !== address) throw new MarketClientError("bad_response");
      return result;
    },

    async walletPnl(address: string, signal?: AbortSignal) {
      const result = await get(`wallet/${checkedAddress(address)}/pnl`, readWalletPnlSnapshot, signal, WALLET_PNL_TIMEOUT_MS)
        .catch((error: unknown) => {
          if (error instanceof MarketClientError && error.code === "not_found") {
            throw new MarketClientError("not_found", "No PnL data for this address. Check the address or try another wallet.");
          }
          throw error;
        });
      if (result.address !== address) throw new MarketClientError("bad_response");
      return result;
    },

    search,

    /** Pool links identify a pair. Match that exact pool to its base token via Bond. */
    async resolvePool(address: string, signal?: AbortSignal) {
      const { results } = await search(checkedAddress(address), signal);
      return results.find((token) => token.poolAddress === address) ?? null;
    },

    trending: (signal?: AbortSignal) => get("trending", readMarketPools, signal),
    newPools: (signal?: AbortSignal) => get("new", readMarketPools, signal),

    async screen(preset: MarketScreenPreset, signal?: AbortSignal) {
      if (!MARKET_SCREEN_PRESETS.includes(preset)) throw new MarketClientError("bad_request");
      const result = await get(`screen?preset=${preset}`, readMarketScreen, signal);
      if (result.preset !== preset) throw new MarketClientError("bad_response");
      return result;
    },

    stocks: (signal?: AbortSignal) => get("stocks", readMarketStocks, signal),
  };
}

export type MarketClient = ReturnType<typeof createMarketClient>;
