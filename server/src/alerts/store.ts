import { readFileSync, statSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_TOTAL_CALLS } from "../calls/store.js";
import type { AlertEntry } from "./node.js";
import { AlertError, MAX_RULES, type AlertRule, type Sample } from "./rules.js";
import { SCOUT_DAILY_POSTS, type ScoutNode } from "./scout.js";

export const MAX_ENTRIES = 10_000;
const MAX_MEMBERSHIPS = 50_000;
const MAX_STATE_BYTES = 384 * 1024 * 1024;

export interface StoredRule {
  rule: AlertRule;
  roomMove?: true;
  owner: string;
  active: boolean | null;
  lastFiredAt: number | null;
}

interface Membership { room: string; did: string; after: number }

interface ScoutState {
  posts: ScoutNode[];
  announcedCalls: string[];
  day: number;
  counts: [string, number][];
}

function emptyScout(): ScoutState { return { posts: [], announcedCalls: [], day: -1, counts: [] }; }

export interface AlertState {
  version: 1;
  cursor: number;
  rules: StoredRule[];
  history: Record<string, Sample[]>;
  members: Membership[];
  entries: AlertEntry[];
  scout: ScoutState;
}

export function withMember(state: AlertState, room: string, did: string): AlertState {
  if (state.members.some((m) => m.room === room && m.did === did)) return state;
  if (state.members.length >= MAX_MEMBERSHIPS) throw new AlertError(503, "Room membership storage is full.");
  return { ...state, members: [...state.members, { room, did, after: state.cursor }] };
}

function load(file: string): AlertState {
  try {
    if (statSync(file).size > MAX_STATE_BYTES) throw new Error("Alert state exceeds its storage budget.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { version: 1, cursor: 0, rules: [], history: {}, members: [], entries: [], scout: emptyScout() };
  }
  const state: AlertState = JSON.parse(readFileSync(file, "utf8"));
  if (state?.version !== 1 || !Number.isSafeInteger(state.cursor) || state.cursor < 0 ||
    !Array.isArray(state.rules) || state.rules.length > MAX_RULES || !state.history || typeof state.history !== "object" ||
    !Array.isArray(state.members) || state.members.length > MAX_MEMBERSHIPS || !Array.isArray(state.entries) || state.entries.length > MAX_ENTRIES) {
    throw new Error("Unrecognized alert state. Restore the data file before starting the evaluator.");
  }
  // Version 1 snapshots written before Scout still contain live alert rules and delivery cursors.
  if (state.scout === undefined) state.scout = emptyScout();
  const scout = state.scout;
  if (!scout || !Array.isArray(scout.posts) || scout.posts.length > MAX_ENTRIES ||
    !Array.isArray(scout.announcedCalls) || scout.announcedCalls.length > MAX_TOTAL_CALLS ||
    !Number.isSafeInteger(scout.day) || !Array.isArray(scout.counts) || scout.counts.length > MAX_MEMBERSHIPS + MAX_TOTAL_CALLS ||
    !scout.counts.every((entry) => Array.isArray(entry) && typeof entry[0] === "string" &&
      Number.isSafeInteger(entry[1]) && entry[1] >= 1 && entry[1] <= SCOUT_DAILY_POSTS)) {
    throw new Error("Unrecognized Scout state. Restore the data file before starting the evaluator.");
  }
  return state;
}

/** One writer per DATA_DIR. A failed write leaves both the visible state and the previous file intact. */
export class AlertStore {
  private readonly file: string;
  private state: AlertState;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly directory: string) {
    this.file = join(directory, "alerts.json");
    this.state = load(this.file);
  }

  get current(): Readonly<AlertState> { return this.state; }

  update(change: (state: AlertState) => AlertState): Promise<void> {
    const write = this.pending.then(async () => {
      const next = change(this.state);
      if (next === this.state) return;
      const bytes = JSON.stringify(next);
      if (Buffer.byteLength(bytes) > MAX_STATE_BYTES) throw new AlertError(503, "Alert storage is full.");
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}.tmp`;
      try {
        await writeFile(temp, bytes, { mode: 0o600, flush: true });
        await rename(temp, this.file);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
      this.state = next;
    });
    this.pending = write.catch(() => {});
    return write;
  }

  idle(): Promise<void> { return this.pending; }
}
