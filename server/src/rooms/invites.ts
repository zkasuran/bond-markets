import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { serverSecret } from "../secret.js";

export const ROOM_ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
export const INVITE_TOKEN = /^bi1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_USES = 50;
const MAX_MEMBERS = 256;
const MAX_SHARED_ROOMS = 10_000;
const MAX_OPEN_INVITES = 32;

function reject(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

interface Room {
  id: string;
  title: string;
  createdAt: string;
  ownerDid: string;
}

interface Invite {
  nonce: string;
  roomId: string;
  expiresAt: number;
  maxUses: number;
  uses: number;
}

function tagFor({ nonce, roomId, expiresAt, maxUses }: Invite): string {
  return createHmac("sha256", serverSecret())
    .update(`bond:room-invite:v1:${nonce}:${roomId}:${expiresAt}:${maxUses}`)
    .digest("base64url");
}

/** The nonce looks up the spending ledger. The MAC authenticates the exact room and terms. */
export class RoomInvites {
  private readonly db: DatabaseSync;

  constructor(filename = ":memory:", private readonly now = Date.now) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt TEXT NOT NULL, ownerDid TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members (roomId TEXT NOT NULL REFERENCES rooms(id), did TEXT NOT NULL, joinedAt TEXT NOT NULL, PRIMARY KEY(roomId, did));
      CREATE TABLE IF NOT EXISTS invites (nonce TEXT PRIMARY KEY, roomId TEXT NOT NULL REFERENCES rooms(id), expiresAt INTEGER NOT NULL, maxUses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS invites_by_room ON invites(roomId);
      CREATE INDEX IF NOT EXISTS invites_by_expiry ON invites(expiresAt);
    `);
  }

  close(): void { this.db.close(); }

  private room(id: string): Room | undefined {
    return this.db.prepare("SELECT id, title, createdAt, ownerDid FROM rooms WHERE id = ?").get(id) as unknown as Room | undefined;
  }

  ownerDid(roomId: string): string | undefined { return this.room(roomId)?.ownerDid; }

  private hasMember(roomId: string, did: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM members WHERE roomId = ? AND did = ?").get(roomId, did);
  }

  /** A local-only room keeps its original relay. Once shared, knowing its public ID is insufficient. */
  canSync(roomId: string, did: string): boolean {
    const room = this.room(roomId);
    return !room || room.ownerDid === did || this.hasMember(roomId, did);
  }

  roster(roomId: string) {
    const room = this.room(roomId);
    if (!room) return null;
    const people = this.db.prepare("SELECT did, joinedAt FROM members WHERE roomId = ? ORDER BY joinedAt, did").all(roomId);
    return { type: "members", roomId, ownerDid: room.ownerDid, people };
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private pinOwner(id: string, did: string, title: string, createdAt: string, denied: string): void {
    const room = this.room(id);
    if (room) {
      if (room.ownerDid !== did) reject(403, denied);
      return;
    }
    const count = this.db.prepare("SELECT COUNT(*) AS n FROM rooms").get()!;
    if (Number(count.n) >= MAX_SHARED_ROOMS) reject(503, "Room directory is full.");
    this.db.prepare("INSERT INTO rooms (id, title, createdAt, ownerDid) VALUES (?, ?, ?, ?)").run(id, title.trim(), createdAt, did);
  }

  /** An offline-created room also needs a pinned owner before a server agent can post there. */
  registerOwner(id: string, did: string, title: string, createdAt: string): void {
    this.transaction(() => this.pinOwner(id, did, title, createdAt, "Only the room owner can manage this room."));
  }

  issue(id: string, did: string, input: unknown) {
    if (!ROOM_ID.test(id) || !input || typeof input !== "object") reject(400, "Invalid room invite request.");
    const { title, createdAt, maxUses = 1 } = input as Record<string, unknown>;
    if (typeof title !== "string" || !title.trim() || title.length > 128) reject(400, "Invalid room title.");
    if (typeof createdAt !== "string" || createdAt.length !== 24 || !Number.isFinite(Date.parse(createdAt)) ||
      new Date(createdAt).toISOString() !== createdAt) reject(400, "Invalid room creation time.");
    if (typeof maxUses !== "number" || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > MAX_USES) {
      reject(400, "Choose between 1 and 50 people.");
    }
    return this.transaction(() => {
      // Rooms originate offline with a private random ULID. Pin the device owner in the same
      // transaction that makes the first share link, before the ID is given to a recipient.
      this.pinOwner(id, did, title, createdAt, "Only the room owner can issue an invite.");

      const now = this.now();
      this.db.prepare("DELETE FROM invites WHERE expiresAt <= ?").run(now);
      const count = this.db.prepare("SELECT COUNT(*) AS n FROM invites WHERE roomId = ?").get(id)!;
      if (Number(count.n) >= MAX_OPEN_INVITES) reject(429, "This room has too many invites. Try again tomorrow.");
      const invite: Invite = { nonce: randomBytes(16).toString("base64url"), roomId: id, expiresAt: now + INVITE_TTL_MS, maxUses, uses: 0 };
      this.db.prepare("INSERT INTO invites (nonce, roomId, expiresAt, maxUses) VALUES (?, ?, ?, ?)")
        .run(invite.nonce, id, invite.expiresAt, maxUses);
      return { roomId: id, token: `bi1.${invite.nonce}.${tagFor(invite)}`, expiresAt: invite.expiresAt, maxUses };
    });
  }

  accept(token: string, roomId: unknown, did: string) {
    if (typeof roomId !== "string" || !ROOM_ID.test(roomId)) reject(400, "Choose a valid room invite.");
    const parts = INVITE_TOKEN.exec(token);
    if (!parts) reject(404, "Invalid room invite.");
    return this.transaction(() => {
      const invite = this.db.prepare("SELECT * FROM invites WHERE nonce = ?").get(parts[1]) as unknown as Invite | undefined;
      if (!invite || !timingSafeEqual(Buffer.from(parts[2]), Buffer.from(tagFor(invite)))) reject(404, "Invalid room invite.");
      if (invite.roomId !== roomId) reject(400, "Invite is for a different room.");
      if (this.now() >= invite.expiresAt) reject(410, "This invite has expired. Ask the owner for a new one.");

      const room = this.room(roomId)!;
      // Membership and the use counter commit together. A retried POST from the same device
      // recovers the result even after the last place was taken, without spending it twice.
      const newMember = did !== room.ownerDid && !this.hasMember(roomId, did);
      if (newMember) {
        if (invite.uses >= invite.maxUses) reject(410, "This invite is used up. Ask the owner for a new one.");
        const count = this.db.prepare("SELECT COUNT(*) AS n FROM members WHERE roomId = ?").get(roomId)!;
        if (Number(count.n) >= MAX_MEMBERS - 1) reject(409, "This room is full.");
        this.db.prepare("INSERT INTO members (roomId, did, joinedAt) VALUES (?, ?, ?)").run(roomId, did, new Date(this.now()).toISOString());
        this.db.prepare("UPDATE invites SET uses = uses + 1 WHERE nonce = ?").run(invite.nonce);
      }
      const { ownerDid, ...metadata } = room;
      return { room: metadata, ownerDid, newMember };
    });
  }
}
