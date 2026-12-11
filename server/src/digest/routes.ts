import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { ROOM_ID, type RoomInvites } from "../rooms/invites.js";
import { refreshRoomMembers } from "../sync.js";
import type { RoomDigests } from "./engine.js";
import { digestTimeZone } from "./schedule.js";
import { MAX_WATCH_EDITS } from "./watch.js";

const settingsInput = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }).strict(),
  z.object({
    enabled: z.literal(true), timeZone: z.string().max(64), title: z.string().trim().min(1).max(128),
    createdAt: z.string().datetime({ precision: 3 }), watch: z.array(z.unknown()).max(MAX_WATCH_EDITS).default([]),
  }).strict(),
]);

function owner(req: FastifyRequest<{ Params: { id: string } }>, invites: RoomInvites) {
  const roomId = req.params.id;
  if (!ROOM_ID.test(roomId)) throw Object.assign(new Error("Choose a valid room."), { statusCode: 400 });
  const pinned = invites.ownerDid(roomId);
  if (req.principal?.kind !== "device" || (pinned && pinned !== req.principal.did)) {
    throw Object.assign(new Error("Only the room owner can manage the daily digest."), { statusCode: 403 });
  }
  return { roomId, did: req.principal.did, pinned };
}

export const digestRoutes: FastifyPluginAsync<{ invites: RoomInvites; digests: RoomDigests }> = async (app, { invites, digests }) => {
  const path = "/v1/rooms/:id/digest";
  app.get<{ Params: { id: string } }>(path, (req) => digests.preference(owner(req, invites).roomId));
  app.put<{ Params: { id: string } }>(path, { bodyLimit: 64 * 1024 }, (req, reply) => {
    const { roomId, did, pinned } = owner(req, invites);
    const settings = settingsInput.safeParse(req.body);
    if (!settings.success) return reply.code(400).send({ error: "Check the daily digest settings and try again." });
    if (!settings.data.enabled) return digests.configure(roomId, did, null);
    const { title, createdAt, watch } = settings.data;
    const timeZone = digestTimeZone(settings.data.timeZone);
    if (!timeZone) return reply.code(400).send({ error: "Choose a valid time zone for the daily digest." });
    if (!pinned) {
      invites.registerOwner(roomId, did, title, createdAt);
      refreshRoomMembers(roomId, invites);
    }
    return digests.configure(roomId, did, timeZone, watch);
  });
};
