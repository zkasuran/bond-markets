import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { MarketPoolListResponse } from "../market/discover-types.js";
import { isSolanaMint } from "../market/shape.js";
import type { MarketService } from "../market/service.js";

const MAX_LOOKUP_MATCHES = 5;
const MAX_CARD_POOLS = 5;
const MAX_CHART_CANDLES = 24;

const address = z.string().min(32).max(44).refine(isSolanaMint, "Expected a Solana address");
const searchQuery = z.string().min(1).max(100).refine(
  (query) => !/\p{Cc}/u.test(query) && query.trim().replace(/^\$/, "").trim().length > 0,
  "Expected a token cashtag, name or Solana mint",
);

function poolCard<T extends MarketPoolListResponse>(list: T) {
  return { card: { kind: "pools" as const, ...list, pools: list.pools.slice(0, MAX_CARD_POOLS) } };
}

export function marketTools(market: MarketService): ToolSet {
  return {
    token_lookup: tool({
      description: "Find candidate Solana mints by cashtag, token name or mint address. Use the chosen mint with another tool to show its card.",
      inputSchema: z.object({ query: searchQuery }).strict(),
      execute: async ({ query }) => {
        const { results, ...meta } = await market.search(query);
        const term = query.trim().replace(/^\$/, "").trim().replace(/\s+/gu, " ");
        const mint = isSolanaMint(term) ? term : null;
        const text = term.toLowerCase();
        const matches = results
          .filter((result) => !mint || result.address === mint)
          .map(({ address, name, symbol, liquidityUsd }) => ({
            address, name, symbol, liquidityUsd,
            exact: mint !== null || name?.toLowerCase() === text || symbol?.toLowerCase() === text,
          }))
          .sort((a, b) => Number(b.exact) - Number(a.exact));
        return { card: null, matches: matches.slice(0, MAX_LOOKUP_MATCHES), ...meta };
      },
    }),
    token_card: tool({
      description: "Show a Solana token's USD price, 24h change, liquidity, volume and top pool by mint address.",
      inputSchema: z.object({ address }).strict(),
      execute: async ({ address }) => ({ card: { kind: "token", ...await market.token(address) } }),
    }),
    token_safety: tool({
      description: "Show a Solana token's safety verdict and measured risk factors by mint address.",
      inputSchema: z.object({ address }).strict(),
      execute: async ({ address }) => ({ card: { kind: "safety", ...await market.safety(address) } }),
    }),
    price_history: tool({
      description: "Show recent USD candles for a Solana mint. Defaults to 24 hourly candles.",
      inputSchema: z.object({
        address,
        tf: z.enum(["15m", "1h", "4h", "1d"]).optional(),
        limit: z.number().int().min(1).max(MAX_CHART_CANDLES).optional(),
      }).strict(),
      execute: async ({ address, tf, limit }) => ({
        card: { kind: "chart", ...await market.ohlcv(address, tf, limit ?? MAX_CHART_CANDLES) },
      }),
    }),
    trending_pools: tool({
      description: "Show the top trending pools on Solana in the past hour.",
      inputSchema: z.object({}).strict(),
      execute: async () => poolCard(await market.trending()),
    }),
    screen_pools: tool({
      description: "Show Solana pools matching a screener preset: liquid movers, fresh but liquid pools or large trading volume.",
      inputSchema: z.object({ preset: z.enum(["liquid_movers", "fresh_but_liquid", "big_volume"]) }).strict(),
      execute: async ({ preset }) => poolCard(await market.screen(preset)),
    }),
  };
}
