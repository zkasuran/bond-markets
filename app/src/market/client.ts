import { allowBearer, bondGatewayBaseUrl, getStreamingFetch, joinUrl } from "../bridge/net";
import { invalidateSession, sessionToken, type SessionSigner } from "../bridge/session";
import {
  InvalidMarketResponse,
  MARKET_SCREEN_PRESETS,
  MAX_PRICE_ADDRESSES,
  readMarketPools,
  readMarketPrices,
  readMarketSafety,
  readMarketScreen,
  readMarketSearch,
  readMarketStocks,
  readMarketToken,
  type MarketScreenPreset,
} from "./contracts";
import { isSolanaAddress } from "./reference";

const REQUEST_TIMEOUT_MS = 25_000;
const MAX_RESPONSE_BYTES = 1 << 20;
const MAX_SEARCH_LENGTH = 100;
const ERROR_MESSAGES = {
  configuration: "Check the Bond server address and try again.",
  session: "Could not open a Bond session. Try again once Bond is ready.",
  bad_request: "Check the market request and try again.",
  not_found: "Market data was not found. Check the token and try again.",
  rate_limited: "Market data is rate limited. Try again shortly.",
  upstream: "Market data is temporarily unavailable. Try again shortly.",
  timeout: "Market data took too long. Try again shortly.",
  network: "Could not reach Bond. Check your connection and try again.",
  bad_response: "Bond returned unreadable market data. Try again shortly.",
  cancelled: "Market request cancelled.",
};

type MarketErrorCode = keyof typeof ERROR_MESSAGES;
const STATUS_ERRORS: Partial<Record<number, MarketErrorCode>> = {
  400: "bad_request", 401: "session", 404: "not_found", 429: "rate_limited", 504: "timeout",
};

export class MarketClientError extends Error {
  constructor(readonly code: MarketErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = "MarketClientError";
  }

  get retryable(): boolean {
    return this.code === "upstream" || this.code === "timeout" || this.code === "network";
  }
}

function cancelBody(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null): void {
  if (body) void body.cancel().catch(() => undefined);
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const { body } = response;
  if (!body || !response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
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

function checkedAddress(address: string): string {
  if (!isSolanaAddress(address)) throw new MarketClientError("bad_request");
  return address;
}

interface MarketClientOptions {
  signer: SessionSigner | null;
  /** Bond's /v1 API root. Defaults to the same gateway used by the built-in bridge. */
  baseUrl?: string;
}

export function createMarketClient({ signer, baseUrl = bondGatewayBaseUrl() }: MarketClientOptions) {
  const gateway = baseUrl.trim().replace(/\/+$/, "");

  async function get<T>(path: string, read: (value: unknown) => T, signal?: AbortSignal): Promise<T> {
    if (!/^https?:\/\/[^/\\@?#\s]+(?:\/[^\\@?#\s]*)?\/v1$/i.test(gateway) || !allowBearer(gateway)) {
      throw new MarketClientError("configuration");
    }
    if (signal?.aborted) throw new MarketClientError("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
    const send = async (token?: string) => {
      if (controller.signal.aborted) throw new MarketClientError("cancelled");
      if (!token) throw new MarketClientError("session");
      return getStreamingFetch()(joinUrl(gateway, `market/${path}`), {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
    };

    try {
      let token = await sessionToken(gateway, signer);
      let response = await send(token);
      if (response.status === 401) {
        cancelBody(response.body);
        invalidateSession(token);
        token = await sessionToken(gateway, signer);
        response = await send(token);
      }
      if (!response.ok) {
        cancelBody(response.body);
        if (response.status === 401) invalidateSession(token);
        throw new MarketClientError(STATUS_ERRORS[response.status] ?? "upstream");
      }
      return read(await readJson(response, controller.signal));
    } catch (error) {
      if (signal?.aborted) throw new MarketClientError("cancelled");
      if (controller.signal.aborted) throw new MarketClientError("timeout");
      if (error instanceof MarketClientError) throw error;
      throw new MarketClientError(error instanceof InvalidMarketResponse ? "bad_response" : "network");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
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
    async prices(addresses: readonly string[], signal?: AbortSignal) {
      const sorted = normalizePriceAddresses(addresses);
      if (!sorted.length || sorted.length > MAX_PRICE_ADDRESSES) throw new MarketClientError("bad_request");
      sorted.forEach(checkedAddress);
      const result = await get(`prices?addresses=${sorted.join(",")}`, readMarketPrices, signal);
      const seen = new Set(result.prices.map(({ address }) => address));
      if (seen.size !== result.prices.length || [...seen].some((address) => !sorted.includes(address))) {
        throw new MarketClientError("bad_response");
      }
      return result;
    },

    async token(address: string, signal?: AbortSignal) {
      const result = await get(`token/${checkedAddress(address)}`, readMarketToken, signal);
      if (result.token.address !== address) throw new MarketClientError("bad_response");
      return result;
    },

    async safety(address: string, signal?: AbortSignal) {
      const result = await get(`token/${checkedAddress(address)}/safety`, readMarketSafety, signal);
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
