import { readFileSync, readdirSync } from "node:fs";

export const COINGECKO_MINTS = {
  jup: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  bonk: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  skr: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
  sol: "So11111111111111111111111111111111111111112",
  usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  fresh: "BDBqZm2Zya8nBFYCyHGK96dPXw8WQZ2aiUJgH7qjpump",
} as const;

const directory = new URL("../fixtures/coingecko/", import.meta.url);
const fixtures = new Set(readdirSync(directory).filter((file) => file.endsWith(".json")));
const solana = "/onchain/networks/solana";

function fixtureText(name: string): string | undefined {
  const file = `${name}.json`;
  return fixtures.has(file) ? readFileSync(new URL(file, directory), "utf8") : undefined;
}

export function readCoingeckoFixture(name: string): unknown {
  const text = fixtureText(name);
  if (text === undefined) throw new Error(`No Coingecko fixture named ${name}`);
  return JSON.parse(text) as unknown;
}

const tokenLabels = new Map<string, string>(Object.entries(COINGECKO_MINTS).map(([label, mint]) => [mint, label]));
const poolLabels = new Map<string, string>(["jup", "bonk", "skr"].map((label) => {
  const capture = readCoingeckoFixture(`pool_${label}`) as { data: { attributes: { address: string } } };
  return [capture.data.attributes.address, label];
}));
const walletCaptures = new Map<string, string>(["wallet_pnl_sample0", "wallet_pnl_sample1"].map((name) => {
  const capture = readCoingeckoFixture(name) as { data: { id: string } };
  return [`/onchain/wallets/${capture.data.id}/pnl`, name];
}));

const paths = new Map([
  [`${solana}/trending_pools`, "trending_pools"],
  [`${solana}/new_pools`, "new_pools"],
  ["/onchain/pools/megafilter", "megafilter"],
  ["/simple/price", "simple_price_fiat"],
  ["/exchange_rates", "exchange_rates"],
  ["/coins/solana/market_chart", "coin_market_chart_sol_1d"],
  ["/coins/markets", "coins_markets_solana_eco"],
  ["/rwas/list", "rwas_list"],
  ["/rwas/apple", "rwa_aapl"],
  ["/rwas/apple/tickers", "rwa_tickers_aapl"],
  ["/rwas/gold", "rwa_xau"],
  ["/rwas/gold/tickers", "rwa_tickers_xau"],
  ...walletCaptures,
]);

function fixtureFor(path: string, query: URLSearchParams): string | undefined {
  const fixed = paths.get(path);
  if (fixed) return fixed;
  if (path.startsWith("/onchain/simple/networks/solana/token_price/")) return "simple_token_price";
  if (path.startsWith(`${solana}/tokens/multi/`)) return "multi_tokens";

  const search = query.get("query") ?? "";
  if (path === "/search" && search === "jupiter") return "search_coins_jupiter";
  if (path === "/onchain/search/pools" && query.get("network") === "solana") {
    const searchLabel = tokenLabels.get(search) ?? search.toLowerCase();
    if (searchLabel === "jup" || searchLabel === "jupiter") return "search_pools_jup";
    if (searchLabel === "bonk") return "search_pools_bonk";
    return undefined;
  }

  const match = /^\/onchain\/networks\/solana\/(tokens|pools)\/([^/]+)(?:\/(.+))?$/.exec(path);
  if (!match) return undefined;
  const [, collection, address, resource] = match;
  const kind = collection === "tokens" ? "token" : "pool";
  const label = (kind === "token" ? tokenLabels : poolLabels).get(address);
  if (!label) return undefined;
  if (!resource) return `${kind}_${label}`;
  if (["top_holders", "holders_chart", "top_traders"].includes(resource)) return `${resource}_${label}`;

  const name = `${kind}_${resource.replaceAll("/", "_")}_${label}`;
  if (resource.startsWith("ohlcv/")) {
    const aggregate = query.get("aggregate") ?? "1";
    if (resource === "ohlcv/minute") {
      // Token OHLCV is sourced from the top pool. Use its recorded 1m trades for that same JUP pool.
      if (label === "jup" && aggregate === "1") {
        const before = query.get("before_timestamp");
        const capture = "token_ohlcv_minute_jup";
        return before && Number(before) >= 1796969280 && Number(before) < 1796970540 ? `${capture}_before` : capture;
      }
      return kind === "pool" && aggregate === "15" ? name : undefined;
    }
    if (aggregate !== "1") return undefined;
  }
  return name;
}

export interface CoingeckoCall {
  path: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
}

interface FailureOptions {
  path?: string;
  headers?: HeadersInit;
  body?: string;
}

interface FakeOptions {
  basePath?: string;
  beforeResponse?: (call: CoingeckoCall) => void | Promise<void>;
  respond?: (call: CoingeckoCall) => Response | undefined;
}

export function createFakeCoingecko({ basePath = "/api/v3", beforeResponse, respond }: FakeOptions = {}) {
  const calls: CoingeckoCall[] = [];
  const failures: Array<FailureOptions & { status: number }> = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.startsWith(`${basePath}/`) ? url.pathname.slice(basePath.length) : url.pathname;
    const call = { path, url, headers: new Headers(init?.headers), redirect: init?.redirect };
    calls.push(call);
    await beforeResponse?.(call);

    const failureIndex = failures.findIndex((failure) => !failure.path || failure.path === path);
    if (failureIndex !== -1) {
      const [failure] = failures.splice(failureIndex, 1);
      return new Response(failure.body ?? null, { status: failure.status, headers: failure.headers });
    }

    const override = respond?.(call);
    if (override) return override;
    const fixture = fixtureFor(path, url.searchParams);
    const body = fixture && fixtureText(fixture);
    if (body !== undefined) return new Response(body, { headers: { "content-type": "application/json" } });
    if (path === "/onchain/search/pools") return Response.json({ data: [] });
    return new Response(null, { status: 404 });
  };

  return {
    fetch,
    calls,
    failNext(status: number, options: FailureOptions = {}) {
      failures.push({ ...options, status });
    },
  };
}
