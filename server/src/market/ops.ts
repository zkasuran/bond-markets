import type { FastifyPluginAsync } from "fastify";
import type { MarketMetrics } from "./metrics.js";

/** The secured parent verifies the bearer and sets the principal. Device sessions cannot read usage. */
export const marketOpsRoutes: FastifyPluginAsync<{ metrics: MarketMetrics }> = async (app, { metrics }) => {
  app.get("/v1/ops/metrics", async (request, reply) => {
    if (request.principal?.kind !== "operator") return reply.code(403).send({ error: "Operator access required." });
    const usage = metrics.snapshot();
    request.log.info({ event: "coingecko_usage", ...usage }, "Coingecko credit usage");
    return usage;
  });
};
