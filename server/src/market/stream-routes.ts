import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { authenticate, bearerFrom } from "../session.js";
import { MarketError } from "./client.js";
import type { MarketService } from "./service.js";
import { MarketPriceStream, MAX_STREAM_TOKENS, type MarketStreamOptions } from "./stream.js";

const MAX_STREAMS_PER_DEVICE = 4;
const MAX_STREAMS_PER_IP = 16;
const MAX_OPEN_STREAMS = 128;
const KEEP_ALIVE_MS = 15_000;
const STREAM_BUFFER_BYTES = 16 * 1024;

export interface MarketStreamRouteOptions extends MarketStreamOptions {
  keepAliveMs?: number;
}

export function registerMarketStream(
  app: FastifyInstance, prices: MarketService["prices"], options: MarketStreamRouteOptions = {},
): void {
  const upstream = new MarketPriceStream(prices, options);
  const sessions = new Map<string, Set<() => void>>();
  const byIp = new Map<string, number>();
  let openCount = 0;

  app.addHook("preClose", async () => {
    for (const streams of sessions.values()) {
      for (const close of streams) close();
    }
    upstream.close();
  });

  app.get<{ Querystring: { addresses?: unknown } }>("/v1/market/stream", { exposeHeadRoute: false }, async (request, reply) => {
    const bearer = bearerFrom(request.headers.authorization);
    const principal = authenticate(bearer);
    if (!principal) return reply.code(401).send({ error: "unauthorized" });
    const key = principal.kind === "device" ? principal.did : "operator";
    const ip = request.ip;
    const streams = sessions.get(key) ?? new Set<() => void>();
    const ipCount = byIp.get(ip) ?? 0;
    if (streams.size >= MAX_STREAMS_PER_DEVICE || ipCount >= MAX_STREAMS_PER_IP || openCount >= MAX_OPEN_STREAMS) {
      throw new MarketError("rate_limited");
    }

    const { addresses } = request.query;
    if (typeof addresses !== "string") throw new MarketError("bad_request");
    const mints = addresses.split(",", MAX_STREAM_TOKENS + 1).map((part) => part.trim());
    const body = new PassThrough({ highWaterMark: STREAM_BUFFER_BYTES });
    const unsubscribe = upstream.subscribe(mints, (event) => write(`event: price\ndata: ${JSON.stringify(event)}\n\n`));

    function write(frame: string): void {
      if (!body.destroyed && !body.write(frame)) close();
    }

    function close(): void {
      if (!streams.delete(close)) return;
      openCount -= 1;
      if (!streams.size) sessions.delete(key);
      const remaining = byIp.get(ip)! - 1;
      if (remaining) byIp.set(ip, remaining);
      else byIp.delete(ip);
      clearInterval(keepAlive);
      unsubscribe();
      reply.raw.destroy();
      body.destroy();
    }

    const keepAlive = setInterval(() => {
      if (!authenticate(bearer)) close();
      else write(": keep-alive\n\n");
    }, options.keepAliveMs ?? KEEP_ALIVE_MS).unref();
    streams.add(close);
    sessions.set(key, streams);
    byIp.set(ip, ipCount + 1);
    openCount += 1;
    reply.raw.once("close", close);
    write(": connected\n\n");
    return reply
      .header("Cache-Control", "no-store, no-transform")
      .header("X-Accel-Buffering", "no")
      .type("text/event-stream; charset=utf-8")
      .send(body);
  });
}
