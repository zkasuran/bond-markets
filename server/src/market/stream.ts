import WebSocket, { type RawData } from "ws";
import { getMarketMetrics, MarketError } from "./client.js";
import type { MarketMetrics } from "./metrics.js";
import { MAX_PRICE_ADDRESSES, type MarketService } from "./service.js";
import { decimal, isSolanaMint, object, type JsonObject } from "./shape.js";

const STREAM_URL = "wss://stream.coingecko.com/v1";
const NETWORK = "solana";
const IDENTIFIER = JSON.stringify({ channel: "OnchainSimpleTokenPrice" });
const SOCKET_READY_MS = 10_000;
const PING_INTERVAL_MS = 10_000;
const MAX_MISSED_PONGS = 2;
const MAX_SOCKET_BYTES = 64 * 1024;
const INITIAL_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;
const REFUSAL_RETRY_MS = 60_000;
const POLL_INTERVAL_MS = 15_000;
export const MAX_STREAM_TOKENS = 100;

export interface MarketPriceEvent {
  address: string;
  priceUsd: string;
  at: string;
}

export interface MarketStreamOptions {
  apiKey?: string;
  url?: string;
  retryBaseMs?: number;
  pingIntervalMs?: number;
  pollIntervalMs?: number;
  metrics?: MarketMetrics;
}

type Listener = (event: MarketPriceEvent) => void;

const usdFormat = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 21 });

function priceEvent(message: JsonObject): MarketPriceEvent | null {
  const { c, n, ta, p, t } = message;
  if (c !== "G1" || n !== NETWORK || typeof ta !== "string" || typeof t !== "number" || !Number.isInteger(t) || t < 0) {
    return null;
  }
  const date = new Date(t * 1_000);
  if (!Number.isFinite(date.getTime())) return null;
  const priceUsd = decimal(typeof p === "number" && Number.isFinite(p) ? usdFormat.format(p) : p);
  return priceUsd === null ? null : { address: ta, priceUsd, at: date.toISOString() };
}

function parseFrame(data: RawData): JsonObject | undefined {
  // ws delivers text messages as a Buffer when using its default binaryType.
  if (!Buffer.isBuffer(data)) return undefined;
  try {
    return object(JSON.parse(data.toString("utf8")));
  } catch {
    return undefined;
  }
}

/** One upstream connection for all active SSE readers in this server. */
export class MarketPriceStream {
  private readonly apiKey: string;
  private readonly metrics: MarketMetrics;
  private readonly listeners = new Map<string, Set<Listener>>();
  private socket?: WebSocket;
  private confirmed = false;
  private closed = false;
  private failures = 0;
  private retryTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private polling = false;

  constructor(private readonly prices: MarketService["prices"], private readonly options: MarketStreamOptions = {}) {
    this.metrics = options.metrics ?? getMarketMetrics();
    this.apiKey = (options.apiKey ?? process.env.COINGECKO_API_KEY ?? "").trim();
  }

  subscribe(input: readonly string[], onPrice: Listener): () => void {
    if (!input.length || input.length > MAX_STREAM_TOKENS || !input.every(isSolanaMint)) {
      throw new MarketError("bad_request");
    }
    const addresses = [...new Set(input)];
    const added = addresses.filter((address) => !this.listeners.has(address));
    if (this.closed || this.listeners.size + added.length > MAX_STREAM_TOKENS) throw new MarketError("rate_limited");

    // Each registration gets its own listener, even when callers reuse the same callback.
    const receive: Listener = (event) => onPrice(event);
    for (const address of addresses) {
      const listeners = this.listeners.get(address);
      if (listeners) listeners.add(receive);
      else this.listeners.set(address, new Set([receive]));
    }
    this.sendTokens("set_tokens", added);
    this.connect();
    if (!this.apiKey || this.retryTimer) this.startPolling();

    return () => {
      const removed: string[] = [];
      for (const address of addresses) {
        const listeners = this.listeners.get(address);
        if (listeners?.delete(receive) && !listeners.size) {
          this.listeners.delete(address);
          removed.push(address);
        }
      }
      this.sendTokens("unset_tokens", removed);
      if (!this.listeners.size) this.clearPollTimer();
    };
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    clearTimeout(this.retryTimer);
    this.clearPollTimer();
    this.socket?.terminate();
  }

  private sendTokens(action: "set_tokens" | "unset_tokens", addresses: readonly string[]): void {
    const socket = this.socket;
    if (!this.confirmed || !addresses.length || socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount >= MAX_SOCKET_BYTES) {
      socket.terminate();
      return;
    }
    const data = JSON.stringify({ "network_id:token_addresses": addresses.map((address) => `${NETWORK}:${address}`), action });
    socket.send(JSON.stringify({ command: "message", identifier: IDENTIFIER, data }), (error) => {
      if (error) socket.terminate();
    });
  }

  private connect(): void {
    if (this.closed || !this.apiKey || this.socket || this.retryTimer || !this.listeners.size) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.options.url ?? STREAM_URL, {
        headers: { "x-cg-pro-api-key": this.apiKey },
        followRedirects: false,
        perMessageDeflate: false,
        maxPayload: MAX_SOCKET_BYTES,
        autoPong: true,
      });
    } catch {
      this.retry(true);
      return;
    }
    this.socket = socket;
    let refused = false;
    let heartbeat: NodeJS.Timeout | undefined;
    let missedPongs = 0;
    const readyDeadline = setTimeout(() => socket.terminate(), SOCKET_READY_MS).unref();

    socket.once("open", () => {
      socket.send(JSON.stringify({ command: "subscribe", identifier: IDENTIFIER }));
      heartbeat = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (missedPongs >= MAX_MISSED_PONGS) socket.terminate();
        else {
          missedPongs += 1;
          socket.ping();
        }
      }, this.options.pingIntervalMs ?? PING_INTERVAL_MS).unref();
    });
    socket.on("pong", () => {
      missedPongs = 0;
      if (this.confirmed) this.failures = 0;
    });
    socket.on("error", () => socket.terminate());
    socket.on("unexpected-response", (_request, response) => {
      refused = response.statusCode === 401 || response.statusCode === 403;
      socket.terminate();
    });
    socket.once("close", (code) => {
      clearTimeout(readyDeadline);
      clearInterval(heartbeat);
      this.socket = undefined;
      this.confirmed = false;
      this.retry(refused || code === 1008);
    });
    socket.on("message", (data, binary) => {
      // Count the provider response once, before decoding or fanout to any SSE readers.
      this.metrics.recordWebsocketMessage();
      if (binary || socket.readyState !== WebSocket.OPEN) return;
      const message = parseFrame(data);
      if (!message) return;
      const code = message.code;
      if (message.type === "reject_subscription" || code === 401 || code === 403 ||
          (typeof code === "number" && code >= 4000 && code < 5000)) {
        refused = true;
        socket.terminate();
      } else if (message.type === "disconnect" || message.type === "error") {
        socket.terminate();
      } else if (!this.confirmed && message.type === "confirm_subscription" && message.identifier === IDENTIFIER) {
        this.confirmed = true;
        clearTimeout(readyDeadline);
        this.clearPollTimer();
        this.sendTokens("set_tokens", [...this.listeners.keys()]);
      } else if (this.confirmed) {
        const event = priceEvent(message);
        if (event) this.publish(event);
      }
    });
  }

  private retry(refused: boolean): void {
    if (this.closed || !this.listeners.size) return;
    const backoff = Math.min(MAX_RETRY_MS, (this.options.retryBaseMs ?? INITIAL_RETRY_MS) * 2 ** this.failures);
    this.failures = Math.min(this.failures + 1, 6);
    const delay = (refused ? REFUSAL_RETRY_MS : backoff) * (0.5 + Math.random() * 0.5);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.connect();
    }, delay).unref();
    this.startPolling();
  }

  private get needsPolling(): boolean {
    return !this.closed && !this.confirmed && this.listeners.size > 0;
  }

  private clearPollTimer(): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
  }

  private startPolling(): void {
    if (this.needsPolling && !this.pollTimer && !this.polling) void this.poll();
  }

  private async poll(): Promise<void> {
    this.polling = true;
    const addresses = [...this.listeners.keys()].sort();
    const batches = [];
    for (let i = 0; i < addresses.length; i += MAX_PRICE_ADDRESSES) {
      batches.push(this.prices(addresses.slice(i, i + MAX_PRICE_ADDRESSES)));
    }
    const results = await Promise.allSettled(batches);
    this.polling = false;
    // A REST request that was already in flight must not replace a resumed live quote.
    if (!this.needsPolling) return;
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      const { prices, asOf } = result.value;
      for (const { address, priceUsd } of prices) this.publish({ address, priceUsd, at: asOf });
    }
    if (this.needsPolling) {
      this.pollTimer = setTimeout(() => {
        this.pollTimer = undefined;
        this.startPolling();
      }, this.options.pollIntervalMs ?? POLL_INTERVAL_MS).unref();
    }
  }

  private publish(event: MarketPriceEvent): void {
    for (const receive of this.listeners.get(event.address) ?? []) receive(event);
  }
}
