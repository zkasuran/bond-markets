import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { MAX_UNIX_SECONDS } from "../market/candles.js";
import type { PriceAt } from "../market/history.js";
import { decimal, isSolanaMint } from "../market/shape.js";
import { publishOnce, readPrivateFile } from "../seeker/storage.js";
import { CallError } from "./errors.js";
import { callSchema, canonicalCall, clusterSchema, signatureSchema } from "./spec.js";

export const MAX_CALLS_PER_ROOM = 100;
export const MAX_TOTAL_CALLS = 2_000;
const MAX_RECORD_BYTES = 8 * 1024;
const mint = z.string().refine(isSolanaMint);
const quote = z.object({
  priceUsd: z.string().refine((s) => decimal(s) !== null && /[1-9]/.test(s)),
  at: z.string().datetime(), tf: z.enum(["1m", "5m", "15m"]), poolAddress: mint,
});
const receiptSchema = z.object({
  call: callSchema, signature: signatureSchema, cluster: clusterSchema,
  blockTime: z.number().int().min(0).max(MAX_UNIX_SECONDS), entry: quote, sgtMint: mint.nullable(),
});
const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("verify"), receipt: receiptSchema }),
  z.object({ type: z.literal("settle"), signature: signatureSchema, close: quote, settledAt: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal("attest"), signature: signatureSchema, sgtMint: mint }),
]);

type Event = z.infer<typeof eventSchema>;
export type StoredCall = z.infer<typeof receiptSchema> & { exit: PriceAt | null; settledAt?: number };
type Submission = Pick<StoredCall, "signature" | "cluster" | "call">;

export function callDataDir(): string {
  return process.env.DATA_DIR || fileURLToPath(new URL("../../data/", import.meta.url));
}

/** Durable JSON receipts. Each call can add one entry, one settlement and one Seeker binding. */
export class CallStore {
  private readonly dir: string;
  private readonly rows = new Map<string, StoredCall>();
  private readonly counts = new Map<string, number>();
  private cursor = 0;

  constructor(dataDir = callDataDir()) {
    this.dir = join(dataDir, "calls");
  }

  private hasSpace(room: string): boolean {
    return this.rows.size < MAX_TOTAL_CALLS && (this.counts.get(room) ?? 0) < MAX_CALLS_PER_ROOM;
  }

  private apply(event: Event) {
    if (event.type === "verify") {
      const { receipt } = event;
      const { room } = receipt.call;
      if (this.rows.has(receipt.signature) || !this.hasSpace(room)) throw new Error("Invalid stored call entry");
      this.rows.set(receipt.signature, { ...receipt, exit: null });
      this.counts.set(room, (this.counts.get(room) ?? 0) + 1);
    } else {
      const row = this.rows.get(event.signature);
      if (!row || (event.type === "settle" ? row.exit : row.sgtMint)) throw new Error("Invalid stored call update");
      this.rows.set(row.signature, event.type === "settle"
        ? { ...row, exit: event.close, ...(event.settledAt === undefined ? {} : { settledAt: event.settledAt }) }
        : { ...row, sgtMint: event.sgtMint });
    }
    this.cursor++;
  }

  private nextFile() { return join(this.dir, `${this.cursor}.json`); }

  private refresh() {
    for (;;) {
      const bytes = readPrivateFile(this.nextFile(), MAX_RECORD_BYTES);
      if (!bytes) return;
      this.apply(eventSchema.parse(JSON.parse(bytes.toString("utf8"))));
    }
  }

  private update(build: () => Event | undefined) {
    for (;;) {
      this.refresh();
      const event = build();
      if (!event) return;
      // Two processes may verify or settle at once. The loser reads the winner's complete record and rechecks.
      if (publishOnce(this.nextFile(), JSON.stringify(event))) {
        this.apply(event);
        return;
      }
    }
  }

  list(room?: string): StoredCall[] {
    this.refresh();
    const rows = [...this.rows.values()];
    return room === undefined ? rows : rows.filter((row) => row.call.room === room);
  }

  private match(input: Submission) {
    const found = this.rows.get(input.signature);
    if (found && (found.cluster !== input.cluster || canonicalCall(found.call) !== canonicalCall(input.call))) throw new CallError("signature_conflict");
    return found;
  }

  find(input: Submission) {
    this.refresh();
    return this.match(input);
  }

  put(receipt: StoredCall): StoredCall {
    this.update(() => {
      const found = this.match(receipt);
      if (found) {
        if (found.sgtMint && receipt.sgtMint && found.sgtMint !== receipt.sgtMint) throw new CallError("invalid_attestation");
        if (!found.sgtMint && receipt.sgtMint) return { type: "attest", signature: receipt.signature, sgtMint: receipt.sgtMint };
        return;
      }
      if (!this.hasSpace(receipt.call.room)) throw new CallError("store_full");
      return { type: "verify", receipt: receiptSchema.parse(receipt) };
    });
    return this.rows.get(receipt.signature)!;
  }

  settleOne(room: string, signature: string, close: PriceAt, settledAt?: number): void {
    this.update(() => {
      const row = this.rows.get(signature);
      if (row && row.call.room === room && !row.exit) return { type: "settle", signature: row.signature, close, settledAt };
    });
  }

  settle(room: string, closes: Map<string, PriceAt>, settledAt?: number): StoredCall[] {
    for (const [signature, close] of closes) this.settleOne(room, signature, close, settledAt);
    return this.list(room);
  }
}
