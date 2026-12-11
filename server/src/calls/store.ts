import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { MAX_UNIX_SECONDS } from "../market/candles.js";
import type { PriceAt } from "../market/history.js";
import { decimal, isSolanaMint } from "../market/shape.js";
import { CallError } from "./errors.js";
import { callSchema, canonicalCall, clusterSchema, signatureSchema } from "./spec.js";

export const MAX_CALLS_PER_ROOM = 100;
const MAX_CALL_ROOMS = 500;
const MAX_ROOM_BYTES = 1024 * 1024;
const mint = z.string().refine(isSolanaMint);
const quote = z.object({
  priceUsd: z.string().refine((s) => decimal(s) !== null && /[1-9]/.test(s)),
  at: z.string().datetime(), tf: z.enum(["1m", "5m", "15m"]), poolAddress: mint,
});
const history = z.array(z.object({
  call: callSchema, signature: signatureSchema, cluster: clusterSchema,
  blockTime: z.number().int().min(0).max(MAX_UNIX_SECONDS), entry: quote, exit: quote.nullable(), sgtMint: mint.nullable(),
})).max(MAX_CALLS_PER_ROOM);

export type StoredCall = z.infer<typeof history>[number];
type Submission = Pick<StoredCall, "signature" | "cluster" | "call">;

function existingCall(rows: StoredCall[], submitted: Submission) {
  const found = rows.find((row) => row.signature === submitted.signature);
  if (found && (found.cluster !== submitted.cluster || canonicalCall(found.call) !== canonicalCall(submitted.call))) {
    throw new CallError("signature_conflict");
  }
  return found;
}

/** One small, atomically replaced JSON file per room. No request value becomes a path segment. */
export class CallStore {
  private readonly dir: string;
  constructor(dataDir: string) {
    this.dir = join(dataDir, "calls");
  }

  private file(room: string): string {
    return join(this.dir, createHash("sha256").update(room).digest("hex") + ".json");
  }

  list(room: string): StoredCall[] {
    const file = this.file(room);
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile() || stat.size > MAX_ROOM_BYTES) throw new Error("Invalid stored call history");
    const rows = history.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!rows.success || rows.data.some((r) => r.call.room !== room) ||
        new Set(rows.data.map((r) => r.signature)).size !== rows.data.length) throw new Error("Invalid stored call history");
    return rows.data;
  }

  find(submitted: Submission): StoredCall | undefined {
    return existingCall(this.list(submitted.call.room), submitted);
  }

  private write(room: string, rows: StoredCall[]): void {
    const file = this.file(room);
    const data = JSON.stringify(rows);
    if (Buffer.byteLength(data) > MAX_ROOM_BYTES) throw new CallError("store_full");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!statSync(file, { throwIfNoEntry: false }) && readdirSync(this.dir).filter((name) => name.endsWith(".json")).length >= MAX_CALL_ROOMS) {
      throw new CallError("store_full");
    }
    writeFileSync(file + ".tmp", data, { mode: 0o600, flush: true });
    renameSync(file + ".tmp", file);
  }

  put(receipt: StoredCall): StoredCall {
    // Re-read after any RPC/price awaits. This read, merge and rename are synchronous in the server process.
    const room = receipt.call.room;
    const rows = this.list(room);
    const found = existingCall(rows, receipt);
    if (found) {
      if (found.sgtMint && receipt.sgtMint && found.sgtMint !== receipt.sgtMint) throw new CallError("invalid_attestation");
      if (!found.sgtMint && receipt.sgtMint) {
        found.sgtMint = receipt.sgtMint;
        this.write(room, rows);
      }
      return found;
    }
    if (rows.length >= MAX_CALLS_PER_ROOM) throw new CallError("store_full");
    rows.push(receipt);
    this.write(room, rows);
    return receipt;
  }

  settle(room: string, closes: Map<string, PriceAt>): StoredCall[] {
    const rows = this.list(room);
    let changed = false;
    for (const row of rows) {
      const close = closes.get(row.signature);
      if (!row.exit && close) {
        row.exit = close;
        changed = true;
      }
    }
    if (changed) this.write(room, rows);
    return rows;
  }
}
