import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, mkdirSync, openSync,
  readFileSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isAddress } from "@solana/kit";
import { SeekerError } from "./errors.js";

const MAX_CLAIMS = 4096;
const MAX_RECORD_BYTES = 128;

export function readPrivateFile(path: string, maxBytes: number): Buffer | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes || (stat.mode & 0o077) !== 0) {
      throw new Error("Invalid private Seeker state file");
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Publish complete bytes only if the destination is still vacant. */
export function publishOnce(path: string, bytes: Buffer | string): boolean {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const staging = join(dir, `.${randomUUID()}.key`);
  const fd = openSync(staging, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    try {
      linkSync(staging, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    const directory = openSync(dir, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    return true;
  } finally {
    closeSync(fd);
    unlinkSync(staging);
  }
}

/** The immutable prefix of numbered JSON records is shared across processes and restarts. */
export class SeekerClaims {
  private readonly owners = new Map<string, string>();
  constructor(private readonly dataDir: string) {}

  private nextFile(): string {
    return join(this.dataDir, "seeker-claims", `${this.owners.size}.json`);
  }

  claim(wallet: string, mints: readonly string[]): string {
    for (;;) {
      while (this.owners.size < MAX_CLAIMS) {
        const record = readPrivateFile(this.nextFile(), MAX_RECORD_BYTES);
        if (!record) break;
        const { mint, wallet: owner } = JSON.parse(record.toString("utf8"));
        if (typeof mint !== "string" || !isAddress(mint) || typeof owner !== "string" ||
            !isAddress(owner) || this.owners.has(mint)) throw new Error("Invalid Seeker claim record");
        this.owners.set(mint, owner);
      }
      const previous = mints.find((mint) => this.owners.get(mint) === wallet);
      if (previous) return previous;
      const mint = mints.find((candidate) => !this.owners.has(candidate));
      if (!mint) throw new SeekerError(409, "sgt_claimed", "Every held Seeker mint was claimed by another wallet.");
      if (this.owners.size >= MAX_CLAIMS) {
        throw new SeekerError(503, "claim_capacity", "The Seeker claim store is full.");
      }
      // A competing writer may take this slot first. Read its durable claim before choosing again.
      if (publishOnce(this.nextFile(), JSON.stringify({ mint, wallet }))) {
        this.owners.set(mint, wallet);
        return mint;
      }
    }
  }
}
