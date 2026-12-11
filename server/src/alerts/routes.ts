import type { FastifyInstance, FastifyRequest } from "fastify";
import type { RoomDigests } from "../digest/engine.js";
import { sendBodyError } from "../market/http-errors.js";
import type { RoomInvites } from "../rooms/invites.js";
import type { Principal } from "../session.js";
import { mountSync } from "../sync.js";
import type { AlertEngine } from "./engine.js";
import { AlertError } from "./rules.js";

declare module "fastify" {
  interface FastifyRequest { principal?: Principal | null }
}

function device(request: FastifyRequest): string {
  if (request.principal?.kind !== "device") throw new AlertError(403, "Use a device session for alerts.");
  return request.principal.did;
}

function cursor(since: unknown): number {
  if (since === undefined) return 0;
  if (typeof since === "string" && /^\d{1,16}$/.test(since) && Number.isSafeInteger(Number(since))) return Number(since);
  throw new AlertError(400, "Use the numeric nextSince cursor from your inbox.");
}

export async function alertRoutes(app: FastifyInstance, { engine }: { engine: AlertEngine }): Promise<void> {
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AlertError) return reply.code(error.statusCode).send({ error: error.message });
    const bodyError = sendBodyError(reply, error);
    if (bodyError) return bodyError;
    req.log.error({ err: error }, "Alert storage failed");
    return reply.code(503).send({ error: "Alert storage is unavailable. Try again shortly." });
  });
  app.post("/v1/alerts", { bodyLimit: 2_048 }, async (req, reply) => {
    const rule = await engine.create(device(req), req.body);
    return reply.code(201).send({ rule });
  });
  app.get<{ Querystring: { room?: unknown } }>("/v1/alerts", async (req) => ({ rules: engine.list(device(req), req.query.room) }));
  app.delete<{ Params: { id: string } }>("/v1/alerts/:id", async (req) => {
    const did = device(req);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(req.params.id)) {
      throw new AlertError(400, "Supply the ID of an alert rule.");
    }
    await engine.remove(did, req.params.id);
    return { deleted: true };
  });
  app.get<{ Querystring: { since?: unknown } }>("/v1/alerts/inbox", async (req) => engine.inbox(device(req), cursor(req.query.since)));
}

export function attachAlertDelivery(app: FastifyInstance, engine: AlertEngine, invites?: RoomInvites, digests?: RoomDigests): void {
  if (invites) engine.setRoomAccess((room, did) => invites.canSync(room, did));
  const digestError = () => app.log.error("Room digest storage or delivery failed");
  const hub = mountSync(app.server, {
    deviceJoined: (room, did) => engine.join(room, did),
    roomNodes: (room, since) => {
      const alerts = engine.roomNodes(room, since);
      try { return [...alerts, ...(digests?.roomNodes(room) ?? [])]; }
      catch { digestError(); return alerts; }
    },
    watchEnabled: (room) => {
      try { return digests?.watchEnabled(room) ?? false; }
      catch { digestError(); return false; }
    },
    receiveWatch: (room, did, edits) => {
      try { digests?.receiveWatch(room, did, edits); }
      catch { digestError(); }
    },
  }, invites);
  app.addHook("onReady", async () => { engine.start(); digests?.start(digestError); });
  app.addHook("preClose", async () => {
    for (const socket of hub.clients) socket.terminate();
    hub.close();
    await Promise.all([engine.stop(), digests?.close()]);
  });
}
