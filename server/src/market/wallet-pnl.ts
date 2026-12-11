import { MarketCache } from "./cache.js";
import { getMarketMetrics, MarketError, type CoingeckoClient, type MarketReader } from "./client.js";
import { decimal, isSolanaMint, label, marketResponse, MAX_DECIMAL_LENGTH, object } from "./shape.js";
import type { MarketWalletPnl, MarketWalletPnlResponse, MarketWalletTokenPnl } from "./types.js";

const WALLET_TTL_MS = 60_000;
const MAX_SCAN_MS = 60_000;
const PAGE_SIZE = 300; // Maximum per_page on the wallet endpoint.
const TOP_TOKENS = 10;

function amount(value: unknown, signed = false): string {
  const text = decimal(value, signed);
  if (text === null) throw new MarketError("upstream");
  return text;
}

function readPage(raw: unknown, address: string) {
  const data = object(raw)?.data;
  if (data === null) throw new MarketError("not_found");
  const resource = object(data);
  const attrs = object(resource?.attributes);
  if (resource?.type !== "wallet_pnl" || resource.id !== address || attrs?.wallet_address !== address) {
    throw new MarketError("upstream");
  }
  const { total_tokens: count, networks, token_stats: rows } = attrs;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
      !Array.isArray(rows) || rows.length > Math.min(count, PAGE_SIZE)) {
    throw new MarketError("upstream");
  }
  if (!Array.isArray(networks) || networks.length > 1 ||
      (count > 0 && networks.length === 0) || !networks.every((entry) => object(entry)?.network === "solana")) {
    throw new MarketError("upstream");
  }
  return {
    totalRealizedPnlUsd: amount(attrs.total_realized_pnl_usd, true),
    totalUnrealizedPnlUsd: amount(attrs.total_unrealized_pnl_usd, true),
    totalTokens: count,
    rows: rows as unknown[],
  };
}

// Every validated amount fits this common decimal scale. The rank never passes through a float.
function scaled(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(MAX_DECIMAL_LENGTH, "0"));
}

interface RankedToken {
  token: MarketWalletTokenPnl;
  magnitude: bigint;
}

function rankToken(raw: unknown): RankedToken {
  const row = object(raw);
  if (row?.network !== "solana" || !isSolanaMint(row.address)) throw new MarketError("upstream");
  const realized = amount(row.realized_pnl_usd, true);
  const unrealized = row.unrealized_pnl_usd === null ? null : amount(row.unrealized_pnl_usd, true);
  const net = scaled(realized) + (unrealized === null ? 0n : scaled(unrealized));
  return {
    magnitude: net < 0n ? -net : net,
    token: {
      address: row.address,
      symbol: label(row.symbol),
      realizedPnlUsd: realized,
      unrealizedPnlUsd: unrealized,
      averageBuyPriceUsd: row.average_buy_price_usd === null ? null : amount(row.average_buy_price_usd),
      averageSellPriceUsd: row.average_sell_price_usd === null ? null : amount(row.average_sell_price_usd),
    },
  };
}

function largestFirst(a: RankedToken, b: RankedToken): number {
  if (a.magnitude !== b.magnitude) return a.magnitude > b.magnitude ? -1 : 1;
  if (a.token.address === b.token.address) return 0;
  return a.token.address < b.token.address ? -1 : 1;
}

async function loadWallet(client: Pick<CoingeckoClient, "get">, address: string): Promise<MarketWalletPnl> {
  const deadline = performance.now() + MAX_SCAN_MS;
  const seen = new Set<string>();
  const top: RankedToken[] = [];
  let totals: Pick<MarketWalletPnl, "totalTokens" | "totalRealizedPnlUsd" | "totalUnrealizedPnlUsd"> | undefined;
  // The upstream default sort is by realized gain. A later page can contain the largest loss.
  for (let page = 1; performance.now() < deadline; page += 1) {
    const raw = await client.get(`/onchain/wallets/${address}/pnl`, {
      networks: "solana", page, per_page: PAGE_SIZE,
    }, { waitForRefill: page > 1 });
    const { rows, ...pageTotals } = readPage(raw, address);
    totals ??= pageTotals;
    // A receipt must not splice pages from two different wallet snapshots.
    if (pageTotals.totalTokens !== totals.totalTokens ||
        scaled(pageTotals.totalRealizedPnlUsd) !== scaled(totals.totalRealizedPnlUsd) ||
        scaled(pageTotals.totalUnrealizedPnlUsd) !== scaled(totals.totalUnrealizedPnlUsd)) {
      throw new MarketError("upstream");
    }
    for (const row of rows) {
      const ranked = rankToken(row);
      const mint = ranked.token.address;
      if (seen.has(mint)) throw new MarketError("upstream");
      seen.add(mint);
      top.push(ranked);
    }
    top.sort(largestFirst);
    top.splice(TOP_TOKENS);
    if (seen.size > totals.totalTokens) throw new MarketError("upstream");
    if (rows.length < PAGE_SIZE || seen.size === totals.totalTokens) {
      return { address, ...totals, tokensRanked: seen.size, topTokens: top.map(({ token }) => token) };
    }
  }
  throw new MarketError("timeout");
}

export function createWalletPnlReader(client: MarketReader, now: () => number) {
  const cache = new MarketCache<MarketWalletPnl>({ now, metrics: getMarketMetrics(client) });
  return async function walletPnl(address: unknown): Promise<MarketWalletPnlResponse> {
    if (!isSolanaMint(address)) throw new MarketError("bad_request");
    return marketResponse(await cache.get(address, WALLET_TTL_MS, () => loadWallet(client, address)));
  };
}
