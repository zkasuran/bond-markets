import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify from "fastify";
import type { FastifyInstance, FastifyLoggerOptions, FastifyReply } from "fastify";
import fastifyStatic from "@fastify/static";
import { config, assertStartupConfig } from "./config.js";
import { authenticate, bearerFrom, issueSession, issueSessionChallenge } from "./session.js";
import { gatewayRoutes } from "./gateway.js";
import { agentRoutes } from "./agent/route.js";
import { marketApiRoutes } from "./market/http.js";
import { getCoingeckoClient, getMarketMetrics } from "./market/client.js";
import type { MarketRoutesOptions } from "./market/routes.js";
import { httpLogger, logFault } from "./logging.js";
import { AlertEngine } from "./alerts/engine.js";
import { attachAlertDelivery } from "./alerts/routes.js";
import { RoomDigests, type DigestOptions } from "./digest/engine.js";
import { digestRoutes } from "./digest/routes.js";
import { refreshRoomMembers } from "./sync.js";
import { RoomInvites } from "./rooms/invites.js";
import { inviteLinkRoute, inviteRoutes } from "./rooms/routes.js";
import { buildCsp, hashesForDist } from "./csp.js";
import { androidAssetLinks } from "./assetlinks.js";
import { spaFileFor, spaRoutes } from "./spa.js";
import { healthRoutes } from "./health.js";
import {
  HTTP_RATE_BURST,
  HTTP_RATE_PER_SEC,
  DEVICE_RATE_BURST,
  DEVICE_RATE_PER_SEC,
  MAX_RATE_LIMIT_KEYS,
  KeyedRateLimiter,
} from "./limits.js";

// Log a fatal fault, then exit non-zero. An uncaughtException or unhandledRejection
// leaves the process in an undefined state (half-written buffers, leaked sockets, a
// partially applied transfer), which Node documents as unsafe to resume. The server
// fails loud and a supervisor restarts it rather than serving corrupt state. The
// exit is injected so the behaviour is testable without killing the test process.
export function onFatal(label: string, err: unknown, exit: (code: number) => void): void {
  logFault(label, err);
  exit(1);
}

// Registered only when the server runs as the entry point, so importing this
// module (for buildApp in a test) never installs process-exiting handlers.
function installCrashHandlers(): void {
  process.on("uncaughtException", (err) => onFatal("uncaughtException", err, (c) => process.exit(c)));
  process.on("unhandledRejection", (reason) =>
    onFatal("unhandledRejection", reason, (c) => process.exit(c)),
  );
}

// Static security headers for the hosted web build. The CSP is strict: scripts
// run only from 'self' plus the sha256 of each inline script the web export
// emitted (Expo Router inlines one hydrate flag), never 'unsafe-inline'. The
// hashes are read from the build at startup so they cannot drift from it.
let CSP = buildCsp([]);

export const API_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cache-Control": "no-store",
};

function setStaticHeaders(reply: FastifyReply): void {
  reply.header("Content-Security-Policy", CSP);
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  reply.header(
    "Permissions-Policy",
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  );
}

// The exported web build lives beside this service in ../app/dist. Resolve it
// from this module so the path holds wherever the repo is checked out.
const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, "../../app/dist");

// Build the configured Fastify app without listening, so a test can drive it with
// inject and the process entry can listen on it.
export async function buildApp(
  options: {
    market?: MarketRoutesOptions;
    alerts?: AlertEngine;
    invites?: RoomInvites;
    digests?: DigestOptions;
    logStream?: FastifyLoggerOptions["stream"];
  } = {},
): Promise<FastifyInstance> {
  const httpLimiter = new KeyedRateLimiter(HTTP_RATE_BURST, HTTP_RATE_PER_SEC, MAX_RATE_LIMIT_KEYS);
  const deviceLimiter = new KeyedRateLimiter(DEVICE_RATE_BURST, DEVICE_RATE_PER_SEC, MAX_RATE_LIMIT_KEYS);
  const alerts = options.alerts ?? new AlertEngine();
  const invites = options.invites ?? new RoomInvites();
  const digests = new RoomDigests(invites, alerts, options.digests);
  const app = Fastify({
    logger: httpLogger(options.logStream),
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    // Router errors precede onSend. Keep the same headers without reflecting the raw URL.
    frameworkErrors(error, _request, reply) {
      reply.raw.writeHead(error.statusCode ?? 500, { ...API_HEADERS, "Content-Type": "application/json; charset=utf-8" });
      reply.raw.end(JSON.stringify({ error: error.code }));
    },
    // Chat context can be large, so lift the body limit well above the 1 MB
    // default.
    bodyLimit: 16 * 1024 * 1024,
    // request.ip is the socket peer by default. Behind a configured proxy it
    // resolves to the real client from X-Forwarded-For, so the rate limiter keys
    // on the caller rather than collapsing to the proxy's single IP. Off unless
    // TRUST_PROXY is set, because the forwarded header is otherwise spoofable.
    trustProxy: config.trustProxy,
  });
  // A route template is useful for diagnostics. The incoming path and query can contain
  // an invite, a wallet address or a search. Never give those bytes to the access logger.
  app.addHook("onResponse", async (request, reply) => {
    request.log.info({ req: request, res: reply, responseTime: reply.elapsedTime }, "request completed");
  });
  app.addHook("onClose", async () => { invites.close(); });

  // API and health responses are JSON, never a page, but they still carry the baseline headers
  // so a sniffing or framing client cannot treat them as one. Web-build responses get the full
  // set (CSP included) from setStaticHeaders, which runs after and overrides these.
  app.addHook("onSend", async (_request, reply, payload) => {
    for (const [k, v] of Object.entries(API_HEADERS)) {
      if (!reply.hasHeader(k)) reply.header(k, v);
    }
    return payload;
  });

  // The paid surface carries its own rate limit and bearer auth, scoped to the
  // plugin the protected routes are registered in. The guard is tied to route
  // registration, not a raw-URL string prefix, so a route added here later cannot
  // be left silently unauthenticated and a request only reaches these handlers
  // after both hooks have run. The compare is constant time.
  // Device sessions: the only unauthenticated /v1 surface. The app signs a fresh challenge
  // with its did:key and gets a short-lived token, so no static secret ships in the client.
  // Rate limited per IP like the rest of /v1; neither route touches a paid upstream.
  await app.register(async (pub) => {
    pub.addHook("onRequest", async (request, reply) => {
      if (!httpLimiter.allow(request.ip)) {
        return reply.code(429).send({ error: "rate limit exceeded" });
      }
    });
    pub.get("/v1/session/challenge", async () => ({ challenge: issueSessionChallenge() }));
    pub.post("/v1/session", async (request, reply) => {
      const session = issueSession(request.body);
      if (!session) return reply.code(401).send({ error: "invalid session proof" });
      return session;
    });
  });

  await app.register(async (secured) => {
    secured.decorateRequest("principal", null);
    secured.addHook("onRequest", async (request, reply) => {
      if (!httpLimiter.allow(request.ip)) {
        return reply.code(429).send({ error: "rate limit exceeded" });
      }
    });
    secured.addHook("onRequest", async (request, reply) => {
      const principal = authenticate(bearerFrom(request.headers.authorization));
      if (!principal) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      request.setDecorator("principal", principal);
      // A second budget per device identity, so one did cannot spend the whole per-IP
      // allowance of a shared network, and abuse is attributable to a key.
      if (principal.kind === "device" && !deviceLimiter.allow(principal.did)) {
        return reply.code(429).send({ error: "rate limit exceeded" });
      }
    });
    await secured.register(gatewayRoutes);
    await secured.register(agentRoutes, { alerts });
    await secured.register(marketApiRoutes, { market: options.market, alerts, invites });
    await secured.register(inviteRoutes, { invites, refreshMembers: (id) => refreshRoomMembers(id, invites) });
    await secured.register(digestRoutes, { invites, digests });
  });
  attachAlertDelivery(app, alerts, invites, digests);

  await app.register(inviteLinkRoute);
  app.get("/health", async () => ({ ok: true }));
  await app.register(healthRoutes, { metrics: getMarketMetrics(options.market?.client) });

  // Digital Asset Links: proves this origin (the app's Mobile Wallet Adapter identity
  // URI) belongs to the Android app signed with the release key, so a wallet can
  // verify the dApp instead of warning "verification failed". Public data only.
  const assetLinks = androidAssetLinks(process.env.ANDROID_PACKAGE, process.env.ANDROID_CERT_SHA256);
  if (assetLinks) {
    // Serialized by hand: Solana Mobile's verifier requires the Content-Type to be exactly
    // "application/json" and rejects the "; charset=utf-8" Fastify would append.
    const body = JSON.stringify(assetLinks);
    app.get("/.well-known/assetlinks.json", async (_req, reply) => {
      reply.raw.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=300" });
      reply.raw.end(body);
      return reply.hijack();
    });
  }

  // Serve the web build as the same origin when it has been exported. Without
  // it the API still runs, the site just is not hosted here yet. Security
  // headers are set on these static responses only, so /v1 and the SSE route
  // are left untouched.
  if (existsSync(webDist)) {
    CSP = buildCsp(hashesForDist(webDist));
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      setHeaders: setStaticHeaders,
    });
    // A reload or deep link on a dynamic route (/room/<id>) has no file of its own. Serve the
    // export's HTML for that route, or its not-found page, instead of the API's JSON 404.
    const routes = spaRoutes(webDist);
    const hasNotFound = existsSync(path.join(webDist, "+not-found.html"));
    app.setNotFoundHandler((request, reply) => {
      const urlPath = (request.raw.url ?? "/").split("?")[0] ?? "/";
      const file = request.method === "GET" || request.method === "HEAD"
        ? spaFileFor(decodeURIComponent(urlPath), routes, hasNotFound)
        : null;
      if (!file) {
        return reply.code(404).send({ message: `Route ${request.method}:${urlPath} not found`, error: "Not Found", statusCode: 404 });
      }
      setStaticHeaders(reply);
      return reply.code(file === "+not-found.html" ? 404 : 200).sendFile(file);
    });
    app.log.info(`serving web build from ${webDist} with ${routes.length} dynamic routes`);
  } else {
    app.log.warn(`web build not found at ${webDist}, skipping static host`);
  }

  return app;
}

async function main(): Promise<void> {
  // Refuse to start on a configuration that must not reach a running server.
  assertStartupConfig();
  installCrashHandlers();

  const stateDir = process.env.DATA_DIR || process.env.STATE_DIRECTORY || path.resolve(here, "../.bond-state");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  getCoingeckoClient(path.join(stateDir, "market-usage.sqlite"));
  const app = await buildApp({
    invites: new RoomInvites(path.join(stateDir, "room-invites.sqlite")),
    digests: { filename: path.join(stateDir, "room-digests.sqlite") },
  });

  // HOST defaults to 127.0.0.1, which keeps the plaintext port private behind a
  // TLS reverse proxy. An operator opens it on every interface deliberately with
  // HOST=0.0.0.0, never by forgetting to set it.
  await app.listen({ port: config.port, host: config.host });
}

// Only run the server when this module is the process entry, so importing it in a
// test starts nothing and installs no exiting handlers.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    logFault("Server startup failed", err);
    process.exit(1);
  });
}
