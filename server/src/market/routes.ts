import type { FastifyInstance } from "fastify";
import { MarketError, type MarketErrorCode } from "./client.js";
import { createMarketService, getMarketService, MAX_PRICE_ADDRESSES, type MarketServiceOptions } from "./service.js";
import { registerMarketStream, type MarketStreamRouteOptions } from "./stream-routes.js";

const statusCodes: Record<MarketErrorCode, number> = {
  rate_limited: 429,
  not_found: 404,
  bad_request: 400,
  upstream: 502,
  timeout: 504,
};

export interface MarketRoutesOptions extends MarketServiceOptions {
  stream?: MarketStreamRouteOptions;
}

/** Register under Bond's secured /v1 plugin. */
export async function marketRoutes(app: FastifyInstance, options: MarketRoutesOptions): Promise<void> {
  const market = options.client || options.now ? createMarketService(options) : getMarketService();

  app.setErrorHandler((err, _request, reply) => {
    const error = err instanceof MarketError ? err : new MarketError("upstream");
    return reply.code(statusCodes[error.code]).send({ error: error.code, message: error.message });
  });

  app.get<{ Querystring: { addresses?: unknown } }>("/v1/market/prices", async (request) => {
    const { addresses } = request.query;
    if (typeof addresses !== "string") throw new MarketError("bad_request");
    return market.prices(addresses.split(",", MAX_PRICE_ADDRESSES + 1).map((part) => part.trim()));
  });

  app.get<{ Params: { address: string } }>("/v1/market/token/:address", async (request) => {
    return market.token(request.params.address);
  });

  app.get<{ Querystring: { q?: unknown } }>("/v1/market/search", async (request) => {
    return market.search(request.query.q);
  });

  app.get<{ Params: { address: string } }>("/v1/market/token/:address/safety", async (request) => {
    return market.safety(request.params.address);
  });

  registerMarketStream(app, market.prices, options.stream);
}
