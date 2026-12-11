import type { FastifyPluginAsync } from "fastify";
import type { AlertEngine } from "../alerts/engine.js";
import { alertRoutes } from "../alerts/routes.js";
import { callsRoutes } from "../calls/routes.js";
import { DEVICE_RATE_BURST, DEVICE_RATE_PER_SEC, TokenBucket } from "../limits.js";
import type { RoomInvites } from "../rooms/invites.js";
import { seekerRoutes } from "../seeker/route.js";
import { getMarketMetrics } from "./client.js";
import { marketOpsRoutes } from "./ops.js";
import { marketRoutes, type MarketRoutesOptions } from "./routes.js";

// Fits the full 100-mint SSE subscription including URL-encoded separators.
const MAX_URI_BYTES = 8 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024; // The phone's JSON reader has the same ceiling.

/** The parent authenticates the principal and debits its IP and device budgets before these hooks. */
export const marketApiRoutes: FastifyPluginAsync<{
  market?: MarketRoutesOptions; alerts: AlertEngine; invites: RoomInvites;
}> = async (app, { market, alerts, invites }) => {
  const operatorBudget = new TokenBucket(DEVICE_RATE_BURST, DEVICE_RATE_PER_SEC);
  app.addHook("onRequest", async (request, reply) => {
    if (request.principal?.kind === "operator" && !operatorBudget.take()) {
      return reply.code(429).send({ error: "rate limit exceeded" });
    }
    if (Buffer.byteLength(request.url) > MAX_URI_BYTES) {
      return reply.code(414).send({ error: "Request URL is too long." });
    }
    if (request.method !== "POST" && (Number(request.headers["content-length"]) > 0 || request.headers["transfer-encoding"])) {
      return reply.header("Connection", "close").code(413).send({ error: "This request does not accept a body." });
    }
  });

  app.addHook("onSend", async (_request, reply, payload) => {
    // JSON is serialized here. SSE is already bounded per frame and by its output buffer.
    if ((typeof payload === "string" || Buffer.isBuffer(payload)) && Buffer.byteLength(payload) > MAX_JSON_BYTES) {
      reply.code(502).type("application/json; charset=utf-8").removeHeader("content-length");
      return JSON.stringify({ error: "upstream", message: "The response exceeds the supported size." });
    }
    return payload;
  });

  await app.register(callsRoutes, { canAccessRoom: (room: string, did: string) => invites.canSync(room, did) });
  await app.register(marketRoutes, market ?? {});
  await app.register(marketOpsRoutes, { metrics: getMarketMetrics(market?.client) });
  await app.register(seekerRoutes);
  await app.register(alertRoutes, { engine: alerts });
};
