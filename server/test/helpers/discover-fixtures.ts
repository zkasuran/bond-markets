import { readFileSync } from "node:fs";
import { readCoingeckoFixture, type CoingeckoCall } from "./fake-coingecko.js";

const supplements = JSON.parse(readFileSync(new URL("../fixtures/discover-rwa.json", import.meta.url), "utf8")) as {
  catalog: unknown[];
  tokens: Record<"apple" | "gold", unknown[]>;
};

export function discoverFixtureResponse({ path, url }: CoingeckoCall): Response | undefined {
  if (path === "/rwas/list") {
    return Response.json([...(readCoingeckoFixture("rwas_list") as unknown[]), ...supplements.catalog]);
  }
  if (url.searchParams.get("tokens") === "true") {
    if (path === "/rwas/apple") {
      const detail = readCoingeckoFixture("rwa_aapl") as Record<string, unknown>;
      return Response.json({ ...detail, tokens: supplements.tokens.apple });
    }
    if (path === "/rwas/gold") {
      const detail = readCoingeckoFixture("rwa_xau") as Record<string, unknown>;
      return Response.json({ ...detail, tokens: supplements.tokens.gold });
    }
  }
  if (path === "/derivatives/underlyings") return Response.json([]);
  return undefined;
}
