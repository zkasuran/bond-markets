import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { AlertEngine, RoomMoveInput } from "../alerts/engine.js";
import { MAX_WINDOW_MINUTES, type AlertRule } from "../alerts/rules.js";
import type { MarketPoolListResponse } from "../market/discover-types.js";
import { FIAT_CURRENCIES } from "../market/fiat.js";
import { compareDecimals, decimal, isSolanaMint, MAX_DECIMAL_LENGTH } from "../market/shape.js";
import type { MarketService } from "../market/service.js";

const MAX_LOOKUP_MATCHES = 5;
const MAX_CARD_POOLS = 5;
const MAX_CHART_CANDLES = 24;
const MAX_CARD_PNL_TOKENS = 5;
const MAX_CARD_IMAGE_CHARS = 2_048;
const USDC_BASE_UNITS = 1_000_000n;

const address = z.string().min(32).max(44).refine(isSolanaMint, "Expected a Solana address");
const searchQuery = z.string().min(1).max(100).refine(
  (query) => !/\p{Cc}/u.test(query) && query.trim().replace(/^\$/, "").trim().length > 0,
  "Expected a token cashtag, name or Solana mint",
);
const fiatAmount = z.string().regex(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/).refine(
  (value) => value === value.trim() && /[1-9]/.test(value), "Expected a positive fiat amount as a decimal string",
);
const threshold = z.string().max(MAX_DECIMAL_LENGTH).refine((value) => decimal(value) !== null && compareDecimals(value, "0") > 0,
  "Expected a positive decimal string");
const windowMinutes = z.number().int().min(1).max(MAX_WINDOW_MINUTES).optional();
const alertInput = z.object({
  token: address,
  kind: z.enum(["price_above", "price_below", "move_pct", "liquidity_drop_pct"]),
  threshold, windowMinutes,
}).strict().superRefine(({ kind, windowMinutes, threshold }, ctx) => {
  if (kind === "move_pct" && windowMinutes === undefined) {
    ctx.addIssue({ code: "custom", path: ["windowMinutes"], message: "A price move requires a window in minutes" });
  }
  if ((kind === "price_above" || kind === "price_below") && windowMinutes !== undefined) {
    ctx.addIssue({ code: "custom", path: ["windowMinutes"], message: "A price level has no time window" });
  }
  if (kind === "liquidity_drop_pct" && compareDecimals(threshold, "100") > 0) {
    ctx.addIssue({ code: "custom", path: ["threshold"], message: "A liquidity drop cannot exceed 100%" });
  }
});

export type CreateScoutAlert = (rule: z.infer<typeof alertInput>) => Promise<AlertRule>;
export type SetScoutMove = (setting: RoomMoveInput) => ReturnType<AlertEngine["setRoomMove"]>;

function decimalParts(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: 10n ** BigInt(fraction.length) };
}

/** Convert validated inputs and round to the nearest USDC base unit. */
function fiatToUsdc(amount: string, fiatPerUsdc: string): string {
  const fiat = decimalParts(amount);
  const rate = decimalParts(fiatPerUsdc);
  const denominator = rate.units * fiat.scale;
  const micros = (fiat.units * rate.scale * USDC_BASE_UNITS + denominator / 2n) / denominator;
  const fraction = (micros % USDC_BASE_UNITS).toString().padStart(6, "0");
  return `${micros / USDC_BASE_UNITS}.${fraction}`;
}

function cardImage(url: string | null): string | null {
  // URL normalization can expand the provider's original text through percent encoding.
  return url !== null && url.length <= MAX_CARD_IMAGE_CHARS ? url : null;
}

function poolCard<T extends MarketPoolListResponse>(list: T) {
  const pools = list.pools.slice(0, MAX_CARD_POOLS).map((pool) => ({
    ...pool, baseToken: { ...pool.baseToken, imageUrl: cardImage(pool.baseToken.imageUrl) },
  }));
  return { card: { kind: "pools" as const, ...list, pools } };
}

export function marketTools(market: MarketService, createAlert?: CreateScoutAlert, setRoomMove?: SetScoutMove): ToolSet {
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
      execute: async ({ address }) => {
        const { token, ...meta } = await market.token(address);
        return { card: { kind: "token", token: { ...token, imageUrl: cardImage(token.imageUrl) }, ...meta } };
      },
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
    wallet_pnl: tool({
      description: "Show recorded realized and unrealized PnL for a public Solana wallet address. Ask the user for a wallet address if they haven't supplied one.",
      inputSchema: z.object({ address }).strict(),
      execute: async ({ address }) => {
        const pnl = await market.walletPnl(address);
        return { card: { kind: "pnl", ...pnl, topTokens: pnl.topTokens.slice(0, MAX_CARD_PNL_TOKENS) } };
      },
    }),
    fiat_convert: tool({
      description: "Quote a positive fiat amount in USDC at the measured Coingecko rate. Returns a quote only and does not move funds.",
      inputSchema: z.object({ amount: fiatAmount, currency: z.enum(FIAT_CURRENCIES) }).strict(),
      execute: async ({ amount, currency }) => {
        const { rates, ...meta } = await market.fiat(currency);
        const fiatPerUsdc = rates[currency].usdc;
        return { card: null, currency, amount, fiatPerUsdc, amountUsdc: fiatToUsdc(amount, fiatPerUsdc), ...meta };
      },
    }),
    ...(createAlert && {
      set_alert: tool({
        description: "Create an alert in this room when requested. Use USD for price levels and percent points for moves or liquidity drops. Specify windowMinutes for move_pct. Liquidity drops default to 60 minutes.",
        inputSchema: alertInput,
        execute: async (rule, { abortSignal }) => {
          abortSignal?.throwIfAborted();
          const { room: _room, ...alert } = await createAlert(rule);
          return { card: null, alert };
        },
      }),
    }),
    ...(setRoomMove && {
      set_room_move: tool({
        description: "Set this room's shared Scout chart note when a mint moves more than a percentage in either direction. The window defaults to 15 minutes. Set threshold to null to stop its notes.",
        inputSchema: z.object({ token: address, threshold: threshold.nullable(), windowMinutes }).strict(),
        execute: async (setting, { abortSignal }) => {
          abortSignal?.throwIfAborted();
          return { card: null, roomMove: await setRoomMove(setting) };
        },
      }),
    }),
  };
}
