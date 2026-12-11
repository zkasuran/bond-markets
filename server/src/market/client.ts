import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { TokenBucket } from "../limits.js";
import { MarketMetrics } from "./metrics.js";

const PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3";
const REQUEST_TIMEOUT_MS = 4_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_RETRIES = 2;
const INITIAL_BACKOFF_MS = 250;
const MAX_RETRY_WAIT_MS = 5_000;
// Leave room in the Analyst plan's 500 requests per minute for other service traffic.
const UPSTREAM_BURST = 12;
const UPSTREAM_REQUESTS_PER_SECOND = 5;

export const marketErrorMessages = {
  rate_limited: "Market data is rate limited. Try again shortly.",
  budget_paused: "Optional market updates resume next month. Live price reads are still available.",
  not_found: "Market data was not found.",
  no_candle: "No closed trading candle covers this time.",
  bad_request: "Check the market request and try again.",
  upstream: "Market data is temporarily unavailable.",
  timeout: "Market data took too long. Try again shortly.",
};

export type MarketErrorCode = keyof typeof marketErrorMessages;

export class MarketError extends Error {
  constructor(readonly code: MarketErrorCode, message = marketErrorMessages[code]) {
    super(message);
    this.name = "MarketError";
  }
}

export type CoingeckoQuery = Readonly<Record<string, string | number | boolean | undefined>>;
type NumberFormat = "number" | "source";

interface ReadOptions {
  /** Source mode preserves every numeric literal, including positional candle values. */
  numbers?: NumberFormat;
  /** Return these numeric JSON fields as their exact decimal literals. */
  decimalFields?: ReadonlySet<string>;
  /** A continuation page can wait for one local token refill instead of restarting its whole scan. */
  waitForRefill?: boolean;
}

export interface CoingeckoClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  metrics?: MarketMetrics;
}

// A digest or refresh can make several nested reads. Keep their priority through awaits and retries.
const optionalWork = new AsyncLocalStorage<true>();

export function isOptionalMarketWork(): boolean { return optionalWork.getStore() === true; }

export async function runOptionalMarketWork<T>(work: () => Promise<T>, metrics = getMarketMetrics()): Promise<T> {
  if (!metrics.canStartOptionalWork()) throw new MarketError("budget_paused");
  return optionalWork.run(true, work);
}

function parseBaseUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim() || PRO_BASE_URL);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
    return url;
  } catch {
    return null;
  }
}

function retryDelay(value: string | null, now: number): number {
  if (value === null) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  // RFC 9110 section 10.2.3 also allows an HTTP date. Numeric fragments are not dates.
  if (!/^[A-Za-z]{3}/.test(value)) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : 0;
}

function statusError(status: number): MarketError {
  if (status === 429) return new MarketError("rate_limited");
  if (status === 404) return new MarketError("not_found");
  if (status === 400 || status === 422) return new MarketError("bad_request");
  return new MarketError("upstream");
}

type Attempt = { ok: true; data: unknown } | { ok: false; status: number; retryAfter: string | null };

export async function readBody(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) throw new MarketError("upstream");
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new MarketError("upstream");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

export class CoingeckoClient {
  readonly metrics: MarketMetrics;
  readonly #apiKey: string;
  readonly #baseUrl: URL | null;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #budget = new TokenBucket(UPSTREAM_BURST, UPSTREAM_REQUESTS_PER_SECOND);

  constructor(options: CoingeckoClientOptions = {}) {
    this.metrics = options.metrics ?? new MarketMetrics();
    this.#apiKey = (options.apiKey ?? process.env.COINGECKO_API_KEY ?? "").trim();
    this.#baseUrl = parseBaseUrl(options.baseUrl ?? process.env.COINGECKO_BASE_URL ?? "");
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.#sleep = options.sleep ?? sleep;
    this.#now = options.now ?? Date.now;
  }

  async get(path: string, query: CoingeckoQuery = {}, readOptions: NumberFormat | ReadOptions = {}): Promise<unknown> {
    const options: ReadOptions = typeof readOptions === "string" ? { numbers: readOptions } : readOptions;
    if (!this.#apiKey || !this.#baseUrl) throw new MarketError("upstream");
    if (!path.startsWith("/") || path.startsWith("//") || /[\\?#]/.test(path)) {
      throw new MarketError("bad_request");
    }
    const url = new URL(`.${path}`, this.#baseUrl);
    if (!url.pathname.startsWith(this.#baseUrl.pathname)) throw new MarketError("bad_request");
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }

    const optional = isOptionalMarketWork();
    for (let attempt = 0; ; attempt += 1) {
      if (!this.takeRateSlot(optional)) {
        if (!options.waitForRefill) throw new MarketError("rate_limited");
        await this.#sleep(Math.ceil(1_000 / UPSTREAM_REQUESTS_PER_SECOND));
        if (!this.takeRateSlot(optional)) throw new MarketError("rate_limited");
      }
      if (!this.metrics.recordRestCall(optional)) throw new MarketError("budget_paused");
      const response = await this.request(url, options);
      if (response.ok) return response.data;

      const { status, retryAfter } = response;
      const error = statusError(status);
      const retryable = status === 429 || (status >= 500 && status <= 599);
      if (!retryable || attempt >= MAX_RETRIES) throw error;
      const delay = Math.max(INITIAL_BACKOFF_MS * 2 ** attempt, retryDelay(retryAfter, this.#now()));
      // A long Retry-After ends this read rather than retrying before the requested time.
      if (delay > MAX_RETRY_WAIT_MS) throw error;
      await this.#sleep(delay);
    }
  }

  private takeRateSlot(optional: boolean): boolean {
    // Paused work must not drain the short-term rate bucket used by foreground quotes.
    if (optional && !this.metrics.canStartOptionalWork()) throw new MarketError("budget_paused");
    return this.#budget.take();
  }

  private async request(url: URL, options: ReadOptions): Promise<Attempt> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new MarketError("timeout"));
        controller.abort();
      }, this.#timeoutMs);
    });

    try {
      return await Promise.race([timeout, this.fetchJson(url, controller.signal, options)]);
    } catch {
      // Fetch and JSON errors may contain upstream text. Never keep their message or cause.
      throw new MarketError(controller.signal.aborted ? "timeout" : "upstream");
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchJson(url: URL, signal: AbortSignal, { numbers, decimalFields }: ReadOptions): Promise<Attempt> {
    const response = await this.#fetch(url, {
      method: "GET",
      headers: { accept: "application/json", "x-cg-pro-api-key": this.#apiKey },
      redirect: "manual",
      signal,
    });
    if (!response.ok || signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status, retryAfter: response.headers.get("retry-after") };
    }

    const text = await readBody(response, signal);
    if (text.includes(this.#apiKey)) throw new MarketError("upstream");
    const data: unknown = JSON.parse(text, (name: string, value: unknown, context?: { source?: string }) => {
      // A provider can echo the key even in a successful response with JSON escapes.
      if (name.includes(this.#apiKey) || (typeof value === "string" && value.includes(this.#apiKey))) {
        throw new MarketError("upstream");
      }
      // Node 22 exposes the original JSON literal before a numeric price loses digits to a double.
      if (typeof value === "number" && (numbers === "source" || decimalFields?.has(name))) return context?.source;
      return value;
    });
    return { ok: true, data };
  }
}

let sharedClient: CoingeckoClient | undefined;

/** The server entry point opens the durable ledger before starting any shared readers. */
export function getCoingeckoClient(usageFile?: string): CoingeckoClient {
  if (usageFile && sharedClient) throw new Error("Market usage storage must be opened before serving requests.");
  return (sharedClient ??= new CoingeckoClient({ metrics: new MarketMetrics({ filename: usageFile }) }));
}

export type MarketReader = Pick<CoingeckoClient, "get"> & { readonly metrics?: MarketMetrics };

export function getMarketMetrics(client?: MarketReader): MarketMetrics {
  return client?.metrics ?? getCoingeckoClient().metrics;
}
