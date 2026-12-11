import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { INVITE_TOKEN, ROOM_ID, type RoomInvites } from "./invites.js";
import type { Principal } from "../session.js";

declare module "fastify" {
  interface FastifyRequest { principal?: Principal | null }
}

function device(request: FastifyRequest): string {
  if (request.principal?.kind === "device") return request.principal.did;
  throw Object.assign(new Error("Sign in with your device to use room invites."), { statusCode: 401 });
}

export const inviteRoutes: FastifyPluginAsync<{
  invites: RoomInvites;
  refreshMembers: (roomId: string) => void;
}> = async (app, { invites, refreshMembers }) => {
  app.post<{ Params: { id: string } }>("/v1/rooms/:id/invites", { bodyLimit: 2048 }, async (req, reply) => {
    const invite = invites.issue(req.params.id, device(req), req.body);
    refreshMembers(invite.roomId);
    return reply.code(201).send(invite);
  });
  app.post<{ Params: { token: string }; Body: { roomId?: unknown } }>("/v1/invites/:token/accept",
    { bodyLimit: 512, logLevel: "silent" }, async (req) => {
      const { room, ownerDid, newMember } = invites.accept(req.params.token, req.body?.roomId, device(req));
      if (newMember) refreshMembers(room.id);
      return { room, ownerDid };
    });
};

// A browser or chat link preview may fetch this page before the recipient taps it. Only
// the authenticated POST from the phone can spend the invite. No script or external asset.
export const inviteLinkRoute: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { room: string }; Querystring: { t?: unknown } }>("/join/:room", { logLevel: "silent" }, async (req, reply) => {
    const { room } = req.params;
    const token = req.query.t;
    if (!ROOM_ID.test(room) || typeof token !== "string" || !INVITE_TOKEN.test(token)) {
      return reply.code(400).send({ error: "Open a complete Bond Markets invite link." });
    }
    return reply.type("text/html; charset=utf-8").header("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
      .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Bond Markets room invite</title></head><body><main><h1>Join a Bond Markets room</h1><p>Open this invite on the phone where you use Bond Markets.</p><p><a href="bondmarkets://join/${room}?t=${token}">Open in Bond Markets</a></p></main></body></html>`);
  });
};
