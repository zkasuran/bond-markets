import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { getMarketMetrics } from "./market/client.js";
import type { MarketMetrics } from "./market/metrics.js";

const COINGECKO_PRO_URL = "https://pro-api.coingecko.com/api/v3";
const PING_TIMEOUT_MS = 2_500;
const PING_CACHE_MS = 60_000;

function gitCommit(): string {
  let commit: string;
  try {
    commit = readFileSync(new URL("./git-commit", import.meta.url), "utf8");
  } catch {
    // An ordinary local build has a checkout instead of a release stamp.
    try {
      commit = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1_000,
        maxBuffer: 1_024,
      });
    } catch {
      return "unknown";
    }
  }
  commit = commit.trim();
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ? commit : "unknown";
}

async function pingCoingecko(url: string, apiKey: string, metrics: MarketMetrics): Promise<boolean> {
  if (!apiKey) return false;
  try {
    metrics.recordRestCall();
    const response = await fetch(url, {
      headers: { "x-cg-pro-api-key": apiKey },
      redirect: "error",
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    // Only the status matters. Discard upstream data without buffering it.
    void response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

export async function healthRoutes(app: FastifyInstance, { metrics = getMarketMetrics() }: { metrics?: MarketMetrics } = {}): Promise<void> {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const commit = gitCommit();
  const baseUrl = process.env.COINGECKO_BASE_URL?.trim() || COINGECKO_PRO_URL;
  const url = `${baseUrl.replace(/\/+$/, "")}/ping`;
  const apiKey = process.env.COINGECKO_API_KEY?.trim() ?? "";
  let probe: Promise<boolean> | undefined;
  let validUntil = 0;

  app.get("/healthz", async () => {
    const refresh = !probe || performance.now() >= validUntil;
    if (apiKey) metrics.recordCacheLookup(!refresh && validUntil !== Infinity);
    if (refresh) {
      // Concurrent checks share this request. Cache failures for the same duration.
      validUntil = Infinity;
      probe = pingCoingecko(url, apiKey, metrics).then((reachable) => {
        validUntil = performance.now() + PING_CACHE_MS;
        return reachable;
      });
    }
    return { ok: true, version, commit, coingecko: { reachable: await probe } };
  });
}
