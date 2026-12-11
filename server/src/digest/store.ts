import { DatabaseSync } from "node:sqlite";
import type { DigestNode } from "./node.js";
import type { WatchEdit } from "./watch.js";

const MAX_ACTIVE_ROOMS = 512;
const MAX_ROOMS_PER_OWNER = 10;
const MAX_WATCH_HEADS = 256;
const RETENTION_MS = 7 * 24 * 60 * 60_000;
const MAX_REPLAY = 7;

export interface DigestSettings {
  roomId: string;
  timeZone: string | null;
  revision: number;
  lastDay: string | null;
  lastAt: number | null;
  lastLamport: number;
}

export class DigestStore {
  private readonly db: DatabaseSync;

  constructor(filename = ":memory:") {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS digest_settings (
        roomId TEXT PRIMARY KEY, ownerDid TEXT NOT NULL, timeZone TEXT, revision INTEGER NOT NULL DEFAULT 1,
        lastDay TEXT, lastAt INTEGER, lastLamport INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS digest_watch (
        roomId TEXT NOT NULL REFERENCES digest_settings(roomId), address TEXT NOT NULL, symbol TEXT,
        removed INTEGER NOT NULL, lamport INTEGER NOT NULL, did TEXT NOT NULL, id TEXT NOT NULL,
        PRIMARY KEY (roomId, address)
      );
      CREATE TABLE IF NOT EXISTS digest_posts (
        roomId TEXT NOT NULL REFERENCES digest_settings(roomId), day TEXT NOT NULL, postedAt INTEGER NOT NULL,
        node TEXT NOT NULL, PRIMARY KEY (roomId, day)
      );
      CREATE INDEX IF NOT EXISTS digest_posts_age ON digest_posts(postedAt);
    `);
  }

  close(): void { this.db.close(); }

  settings(roomId: string): DigestSettings | undefined {
    return this.db.prepare("SELECT * FROM digest_settings WHERE roomId = ?").get(roomId) as DigestSettings | undefined;
  }

  enabledRooms(): DigestSettings[] {
    return this.db.prepare("SELECT * FROM digest_settings WHERE timeZone IS NOT NULL ORDER BY lastAt, roomId").all() as unknown as DigestSettings[];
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

  configure(roomId: string, ownerDid: string, timeZone: string | null, edits: WatchEdit[]): void {
    this.transaction(() => {
      const previous = this.settings(roomId);
      if (timeZone === null && !previous?.timeZone) return;
      if (timeZone !== null && !previous?.timeZone) {
        const { total, owned } = this.db.prepare(`
          SELECT COUNT(*) AS total, COUNT(CASE WHEN ownerDid = ? THEN 1 END) AS owned
          FROM digest_settings WHERE timeZone IS NOT NULL
        `).get(ownerDid)!;
        if (Number(total) >= MAX_ACTIVE_ROOMS || Number(owned) >= MAX_ROOMS_PER_OWNER) {
          throw Object.assign(new Error("Daily digest capacity reached. Turn off an older digest and try again."), { statusCode: 409 });
        }
      }
      this.db.prepare(`
        INSERT INTO digest_settings (roomId, ownerDid, timeZone) VALUES (?, ?, ?)
        ON CONFLICT (roomId) DO UPDATE SET timeZone = excluded.timeZone, revision = revision + 1
        WHERE digest_settings.timeZone IS NOT excluded.timeZone
      `).run(roomId, ownerDid, timeZone);
      if (timeZone === null) this.db.prepare("DELETE FROM digest_watch WHERE roomId = ?").run(roomId);
      else this.writeEdits(roomId, edits);
    });
  }

  updateWatch(roomId: string, edits: WatchEdit[]): void {
    if (!edits.length) return;
    this.transaction(() => {
      if (this.settings(roomId)?.timeZone) this.writeEdits(roomId, edits);
    });
  }

  private writeEdits(roomId: string, edits: WatchEdit[]): void {
    if (!edits.length) return;
    const upsert = this.db.prepare(`
      INSERT INTO digest_watch (roomId, address, symbol, removed, lamport, did, id) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (roomId, address) DO UPDATE SET
        symbol = excluded.symbol, removed = excluded.removed, lamport = excluded.lamport, did = excluded.did, id = excluded.id
      WHERE (excluded.lamport, excluded.did, excluded.id) > (digest_watch.lamport, digest_watch.did, digest_watch.id)
    `);
    let changed = false;
    for (const { address, symbol, removed, lamport, did, id } of edits) {
      if (upsert.run(roomId, address, symbol, Number(removed), lamport, did, id).changes) changed = true;
    }
    if (changed) this.db.prepare(`
      DELETE FROM digest_watch WHERE roomId = ? AND address IN (
        SELECT address FROM digest_watch WHERE roomId = ? ORDER BY lamport DESC, did DESC, id DESC LIMIT -1 OFFSET ?
      )
    `).run(roomId, roomId, MAX_WATCH_HEADS);
  }

  watched(roomId: string): { address: string; symbol: string | null }[] {
    return this.db.prepare(`
      SELECT address, symbol FROM digest_watch WHERE roomId = ? AND removed = 0 ORDER BY lamport DESC, did DESC, id DESC
    `).all(roomId) as { address: string; symbol: string | null }[];
  }

  publish(settings: DigestSettings, day: string, now: number, node: DigestNode): boolean {
    return this.transaction(() => {
      const updated = this.db.prepare(`
        UPDATE digest_settings SET lastDay = ?, lastAt = ?, lastLamport = ?
        WHERE roomId = ? AND revision = ? AND timeZone IS NOT NULL AND (lastDay IS NULL OR lastDay < ?)
      `).run(day, now, node.lamport, settings.roomId, settings.revision, day);
      if (!updated.changes) return false;
      this.db.prepare("INSERT INTO digest_posts (roomId, day, postedAt, node) VALUES (?, ?, ?, ?)")
        .run(settings.roomId, day, now, JSON.stringify(node));
      this.db.prepare("DELETE FROM digest_posts WHERE postedAt < ?").run(now - RETENTION_MS);
      return true;
    });
  }

  roomNodes(roomId: string, now: number): DigestNode[] {
    const rows = this.db.prepare("SELECT node FROM digest_posts WHERE roomId = ? AND postedAt >= ? ORDER BY day DESC LIMIT ?")
      .all(roomId, now - RETENTION_MS, MAX_REPLAY);
    return rows.map(({ node }) => JSON.parse(String(node)) as DigestNode);
  }
}
