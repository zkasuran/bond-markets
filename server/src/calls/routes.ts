import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { MarketError } from "../market/client.js";
import { sendBodyError, sendMarketError } from "../market/http-errors.js";
import type { PriceAt } from "../market/history.js";
import { getMarketService, MAX_PRICE_ADDRESSES, type MarketService } from "../market/service.js";
import { MARKET_ATTRIBUTION } from "../market/types.js";
import { verifyAnchor } from "./anchor.js";
import { CallError } from "./errors.js";
import { callReturn, maturity, percent, rankCallers } from "./score.js";
import { seekerVerifier } from "./seeker.js";
import { callHash, callSchema, clusterSchema, roomId, signatureSchema } from "./spec.js";
import { CallStore, type StoredCall } from "./store.js";

const MAX_PENDING_ANCHORS = 16;
const MAX_VERIFY_BODY = 8 * 1024;
const submission = z.object({
  call: callSchema, signature: signatureSchema, cluster: clusterSchema, attestation: z.unknown().optional(),
}).strict();

interface CallsOptions {
  dataDir?: string;
  now?: () => number;
  market?: Pick<MarketService, "priceAt" | "prices">;
  send?: typeof fetch;
  canAccessRoom?: (room: string, did: string) => boolean;
}

function receipt(row: StoredCall) {
  const { call, signature, cluster, blockTime, entry, sgtMint } = row;
  return { call, signature, cluster, hash: callHash(call), blockTime, entry, sgtMint, resolvesAt: new Date(maturity(row) * 1000).toISOString() };
}

function requestedRoom(query: unknown): string {
  const parsed = z.object({ room: roomId }).safeParse(query);
  if (!parsed.success) throw new CallError("bad_request");
  return parsed.data.room;
}

export async function callsRoutes(app: FastifyInstance, options: CallsOptions): Promise<void> {
  const dataDir = options.dataDir ?? (process.env.DATA_DIR || fileURLToPath(new URL("../../data/", import.meta.url)));
  const store = new CallStore(dataDir);
  const attestedMint = seekerVerifier(dataDir);
  const market = options.market ?? getMarketService();
  const now = options.now ?? Date.now;
  const rpcUrls = {
    devnet: process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com",
    "mainnet-beta": process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com",
  };
  const pending = new Map<string, Promise<StoredCall>>();

  function checkRoom(request: FastifyRequest, room: string) {
    const principal = request.principal;
    if (principal?.kind === "device" && options.canAccessRoom && !options.canAccessRoom(room, principal.did)) {
      throw new CallError("room_forbidden");
    }
  }

  async function verify(input: z.infer<typeof submission>, deviceDid?: string): Promise<StoredCall> {
    let row = store.find(input);
    // Any member can recheck a signed receipt. Only its named device may introduce a new call.
    if (!row && deviceDid && deviceDid !== input.call.did) throw new CallError("wrong_device");
    const sgtMint = input.attestation === undefined ? null : attestedMint(input.attestation, input.call);
    if (!row) {
      const { call, signature, cluster } = input;
      const key = `${cluster}:${signature}:${callHash(call)}`;
      let task = pending.get(key);
      if (!task) {
        if (pending.size >= MAX_PENDING_ANCHORS) throw new CallError("busy");
        task = (async () => {
          const blockTime = await verifyAnchor(call, signature, { cluster, url: rpcUrls[cluster] }, options.send);
          const entry = await market.priceAt(call.token, blockTime).catch((err: unknown) => {
            const lastBucketEnd = blockTime - blockTime % 900 + 900;
            if (err instanceof MarketError && err.code === "no_candle" && now() < lastBucketEnd * 1000) throw new CallError("price_pending");
            throw err;
          });
          return store.put({ call, signature, cluster, blockTime, entry, sgtMint, exit: null });
        })().finally(() => pending.delete(key));
        pending.set(key, task);
      }
      row = await task;
    }
    return sgtMint && sgtMint !== row.sgtMint ? store.put({ ...row, sgtMint }) : row;
  }

  async function settleRoom(room: string, at: number) {
    const rows = store.list(room);
    const closes = new Map<string, PriceAt>();
    for (const row of rows) {
      const due = maturity(row);
      if (row.exit || at < due) continue;
      try {
        closes.set(row.signature, await market.priceAt(row.call.token, due));
      } catch (err) {
        if (!(err instanceof MarketError)) throw err;
        // A missing candle leaves just this call awaiting its horizon price. Retry on the next read.
        if (err.code !== "no_candle" && err.code !== "not_found") break;
      }
    }
    return closes.size ? store.settle(room, closes) : rows;
  }

  async function livePrices(rows: StoredCall[], at: number) {
    const tokens = [...new Set(rows.filter((r) => !r.exit && at < maturity(r)).map((r) => r.call.token))];
    const prices = new Map<string, { priceUsd: string; at: string; stale: boolean }>();
    for (let i = 0; i < tokens.length; i += MAX_PRICE_ADDRESSES) {
      try {
        const batch = await market.prices(tokens.slice(i, i + MAX_PRICE_ADDRESSES));
        for (const price of batch.prices) prices.set(price.address, { priceUsd: price.priceUsd, at: batch.asOf, stale: batch.stale });
      } catch (err) {
        if (!(err instanceof MarketError)) throw err;
      }
    }
    return prices;
  }

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof CallError) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    if (err instanceof MarketError) return sendMarketError(reply, err);
    const bodyError = sendBodyError(reply, err);
    if (bodyError) return bodyError;
    return reply.code(503).send({ error: "storage_unavailable", message: "Call history is unavailable. Try again shortly." });
  });

  app.post("/v1/calls/verify", { bodyLimit: MAX_VERIFY_BODY }, async (request) => {
    const parsed = submission.safeParse(request.body);
    if (!parsed.success) throw new CallError("bad_request");
    checkRoom(request, parsed.data.call.room);
    const row = await verify(parsed.data, request.principal?.kind === "device" ? request.principal.did : undefined);
    return { ...receipt(row), attribution: MARKET_ATTRIBUTION };
  });

  app.get("/v1/calls", async (request) => {
    const room = requestedRoom(request.query);
    checkRoom(request, room);
    const at = Math.floor(now() / 1000);
    const rows = await settleRoom(room, at);
    const prices = await livePrices(rows, at);
    const calls = rows.sort((a, b) => b.blockTime - a.blockTime || a.signature.localeCompare(b.signature)).map((row) => {
      const status = row.exit ? "resolved" : at < maturity(row) ? "open" : "awaiting_price";
      const mark = row.exit ?? (status === "open" ? prices.get(row.call.token) : null);
      return {
        ...receipt(row), status, exit: row.exit, currentPriceUsd: mark?.priceUsd ?? null, priceAsOf: mark?.at ?? null,
        stale: !!mark && "stale" in mark && mark.stale,
        returnPct: mark ? percent(callReturn(row.entry.priceUsd, mark.priceUsd, row.call.direction)) : null,
      };
    });
    return { room, calls, attribution: MARKET_ATTRIBUTION };
  });

  app.get("/v1/calls/leaderboard", async (request) => {
    const room = requestedRoom(request.query);
    checkRoom(request, room);
    const rows = await settleRoom(room, Math.floor(now() / 1000));
    return { room, leaderboard: rankCallers(rows), attribution: MARKET_ATTRIBUTION };
  });
}
