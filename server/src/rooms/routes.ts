import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { INVITE_TOKEN, ROOM_ID, type RoomInvites } from "./invites.js";
import type { Principal } from "../session.js";
import { mainnetSkrReader } from "../seeker/mainnet.js";
import { roomHolderLookup, SkrAccessError, verifiedRoomWallet } from "./skr.js";

const ROOM_BODY_BYTES = 2048;

function device(request: FastifyRequest): string {
  const principal = request.getDecorator<Principal>("principal");
  if (principal?.kind === "device") return principal.did;
  throw Object.assign(new Error("Sign in with your device to use room invites."), { statusCode: 401 });
}

export const inviteRoutes: FastifyPluginAsync<{
  invites: RoomInvites;
  refreshMembers: (roomId: string) => void;
}> = async (app, { invites, refreshMembers }) => {
  const readSkr = mainnetSkrReader(process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com");
  const lookupHolders = roomHolderLookup(readSkr);

  app.post<{ Params: { id: string } }>("/v1/rooms/:id/skr-only", { bodyLimit: ROOM_BODY_BYTES }, async (req, reply) => {
    const room = invites.createSkrRoom(req.params.id, device(req), req.body);
    refreshMembers(room.roomId);
    return reply.code(201).send(room);
  });
  app.post<{ Params: { id: string }; Body: { binding?: unknown } }>("/v1/rooms/:id/skr-holders",
    { bodyLimit: ROOM_BODY_BYTES }, async (req) => {
      const did = device(req);
      const wallet = verifiedRoomWallet(req.body?.binding, did);
      return lookupHolders(invites.badgeWallets(req.params.id, did, wallet), req.signal);
    });
  app.post<{ Params: { id: string }; Body: { binding?: unknown } }>("/v1/rooms/:id/invites", { bodyLimit: ROOM_BODY_BYTES }, async (req, reply) => {
    const did = device(req);
    const invite = invites.issue(req.params.id, did, req.body, verifiedRoomWallet(req.body?.binding, did));
    refreshMembers(invite.roomId);
    return reply.code(201).send(invite);
  });
  app.post<{ Params: { token: string }; Body: { roomId?: unknown; binding?: unknown } }>("/v1/invites/:token/accept",
    { bodyLimit: ROOM_BODY_BYTES, logLevel: "silent" }, async (req) => {
      const did = device(req);
      const { token } = req.params;
      const roomId = req.body?.roomId;
      const required = invites.requiresSkr(token, roomId, did);
      const wallet = verifiedRoomWallet(req.body?.binding, did);
      let holdsSkr = false;
      if (required) {
        if (!wallet) throw new SkrAccessError("skr_binding_required");
        try {
          holdsSkr = await readSkr(wallet.walletAddress, req.signal);
        } catch {
          throw new SkrAccessError("skr_unavailable");
        }
      }
      const { room, ownerDid, newMember } = invites.accept(token, roomId, did, wallet, holdsSkr);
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
