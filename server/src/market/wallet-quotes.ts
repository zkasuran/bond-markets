import type { FastifyInstance } from "fastify";
import { MarketCache } from "./cache.js";
import { MarketError, readBody } from "./client.js";
import { isSolanaMint, object } from "./shape.js";

const UPSTREAM = "https://lite-api.jup.ag/swap/v1";
const MAX_U64 = 2n ** 64n - 1n;

function quoteFields(inputMint: unknown, outputMint: unknown, amount: unknown, slippage: unknown) {
  if (!isSolanaMint(inputMint) || !isSolanaMint(outputMint) || inputMint === outputMint ||
      typeof amount !== "string" || !/^[1-9]\d{0,19}$/.test(amount) || BigInt(amount) > MAX_U64 ||
      typeof slippage !== "string" || !/^\d{1,5}$/.test(slippage) || Number(slippage) > 10_000) {
    throw new MarketError("bad_request");
  }
  return { inputMint, outputMint, amount, slippageBps: String(Number(slippage)) };
}

async function upstream(path: string, body?: object) {
  const signal = AbortSignal.timeout(5_000);
  const response = await fetch(`${UPSTREAM}/${path}`, { redirect: "error", signal,
    method: body ? "POST" : "GET", headers: { "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
    void response.body?.cancel().catch(() => undefined);
    throw new MarketError(response.status === 429 ? "rate_limited" : "upstream");
  }
  const data = object(JSON.parse(await readBody(response, signal)));
  if (!data) throw new MarketError("upstream");
  return data;
}

/** Fixed upstream methods for the wallet's route quotes and unsigned builds. */
export function registerWalletQuotes(app: FastifyInstance) {
  const cache = new MarketCache<Record<string, unknown>>();
  app.get("/v1/market/jupiter/quote", async (request) => {
    const q = object(request.query) ?? {};
    const fields = quoteFields(q.inputMint, q.outputMint, q.amount, q.slippageBps);
    const key = new URLSearchParams(fields).toString();
    const result = await cache.get(key, 3_000, async () => {
      const quote = await upstream(`quote?${key}`);
      if (quote.inputMint !== fields.inputMint || quote.outputMint !== fields.outputMint ||
          quote.inAmount !== fields.amount || quote.slippageBps !== Number(fields.slippageBps)) throw new MarketError("upstream");
      return quote;
    });
    if (result.stale) throw new MarketError("upstream");
    return result.value;
  });

  app.post("/v1/market/jupiter/swap", { bodyLimit: 64 * 1024 }, async (request) => {
    const body = object(request.body);
    const quote = object(body?.quoteResponse);
    if (!body || !quote || !isSolanaMint(body.userPublicKey) || typeof body.wrapAndUnwrapSol !== "boolean" ||
        typeof quote.slippageBps !== "number" || !Array.isArray(quote.routePlan) || quote.routePlan.length > 64) throw new MarketError("bad_request");
    quoteFields(quote.inputMint, quote.outputMint, quote.inAmount, String(quote.slippageBps));
    return upstream("swap", { quoteResponse: quote, userPublicKey: body.userPublicKey,
      wrapAndUnwrapSol: body.wrapAndUnwrapSol, dynamicComputeUnitLimit: true });
  });
}
