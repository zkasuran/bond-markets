import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { CallStore } from "../calls/store.js";
import { compareDecimals, isSolanaMint } from "../market/shape.js";
import { getMarketService, MAX_PRICE_ADDRESSES, type MarketService } from "../market/service.js";
import { publishRoomNode } from "../sync.js";
import { createRoomDelivery, type RoomEvent, type RoomNode } from "./delivery.js";
import type { AlertEntry } from "./node.js";
import { AlertError, COOLDOWN_MS, matchRule, MAX_DEVICE_RULES, MAX_RULES, MAX_WINDOW_MINUTES, MINUTE, parseRule, validRoom, type AlertRule, type Sample } from "./rules.js";
import { createCallSweep } from "./scout.js";
import { AlertStore, withMember, type AlertState, type StoredRule } from "./store.js";

const MIN_INTERVAL_MS = 15_000; // The market service caches a price snapshot for 15 seconds.
const MAX_SAMPLES = 1 + MAX_WINDOW_MINUTES * MINUTE / MIN_INTERVAL_MS;
const BATCH_SPACING_MS = 250; // Stay below the market client's shared five-request-per-second budget.
const INBOX_PAGE_SIZE = 100;

interface AlertOptions {
  dataDir?: string;
  prices?: MarketService["prices"];
  priceAt?: MarketService["priceAt"];
  now?: () => number;
  publish?: (room: string, node: RoomNode) => void;
  newRuleId?: () => string;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

export interface RoomMoveInput { token: string; threshold: string | null; windowMinutes?: number }

function checkRuleCapacity(rules: readonly StoredRule[], did: string) {
  if (rules.length >= MAX_RULES || rules.filter((r) => r.owner === did).length >= MAX_DEVICE_RULES) {
    throw new AlertError(429, "Alert rule capacity reached. Remove a rule before adding another.");
  }
}

function withoutRule(state: AlertState, removed: StoredRule): AlertState {
  const rules = state.rules.filter((r) => r !== removed);
  const history = { ...state.history };
  if (!rules.some((r) => r.rule.token === removed.rule.token)) delete history[removed.rule.token];
  return { ...state, rules, history };
}

export class AlertEngine {
  private readonly store: AlertStore;
  private readonly deliver = createRoomDelivery();
  private readonly sweepCalls: ReturnType<typeof createCallSweep>;
  private readonly interval: number;
  private readonly now: () => number;
  private readonly prices: MarketService["prices"];
  private readonly report: (error: unknown) => void;
  private canAccessRoom: (room: string, did: string) => boolean = () => true;
  private tick?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(private readonly options: AlertOptions = {}) {
    this.store = new AlertStore(options.dataDir ?? (process.env.DATA_DIR || process.env.STATE_DIRECTORY || "data"));
    this.sweepCalls = createCallSweep(new CallStore(options.dataDir), options.priceAt ?? ((mint, at) => getMarketService().priceAt(mint, at)));
    this.interval = options.intervalMs ?? Number(process.env.ALERT_INTERVAL_MS ?? MINUTE);
    if (!Number.isSafeInteger(this.interval) || this.interval < MIN_INTERVAL_MS || this.interval > 2_147_483_647) {
      throw new Error(`ALERT_INTERVAL_MS must be an integer from ${MIN_INTERVAL_MS} to 2147483647.`);
    }
    this.now = options.now ?? Date.now;
    this.prices = options.prices ?? ((addresses) => getMarketService().prices(addresses));
    this.report = options.onError ?? ((error) => console.error("Alert evaluator:", error instanceof Error ? error.message : "read failed"));
  }

  setRoomAccess(check: (room: string, did: string) => boolean): void {
    this.canAccessRoom = check;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.evaluate().catch(this.report); }, this.interval);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    try { await this.tick; } finally { await this.store.idle(); }
  }

  join(room: string, did: string): Promise<void> {
    if (!validRoom(room)) return Promise.resolve(); // Existing sync-only rooms may use other identifiers.
    return this.store.update((state) => withMember(state, room, did));
  }

  async create(did: string, input: unknown): Promise<AlertRule> {
    const rule = { ...parseRule(input), id: (this.options.newRuleId ?? randomUUID)(), createdAt: new Date(this.now()).toISOString() };
    await this.store.update((state) => {
      if (!this.canAccessRoom(rule.room, did)) throw new AlertError(403, "Join this room before adding alerts.");
      checkRuleCapacity(state.rules, did);
      const enrolled = withMember(state, rule.room, did);
      return { ...enrolled, rules: [...state.rules, { rule, owner: did, active: null, lastFiredAt: null }] };
    });
    return rule;
  }

  /** Room members share one chart threshold per mint. Repeating a setting keeps its crossing history. */
  async setRoomMove(did: string, room: string, { token, threshold, windowMinutes }: RoomMoveInput) {
    if (!validRoom(room) || !isSolanaMint(token)) throw new AlertError(400, "Check the room and Solana mint.");
    const setting = threshold === null ? null : parseRule({ room, token, kind: "move_pct", threshold, windowMinutes: windowMinutes ?? 15 });
    await this.store.update((state) => {
      if (!this.canAccessRoom(room, did)) throw new AlertError(403, "Join this room before changing its Scout notes.");
      const prior = state.rules.find((r) => r.roomMove && r.rule.room === room && r.rule.token === token);
      if (!setting) return prior ? withoutRule(state, prior) : state;
      if (prior && this.canAccessRoom(room, prior.owner) && prior.rule.windowMinutes === setting.windowMinutes &&
        compareDecimals(prior.rule.threshold, setting.threshold) === 0) return state;
      const rules = state.rules.filter((r) => r !== prior);
      checkRuleCapacity(rules, did);
      const rule = { ...setting, id: prior?.rule.id ?? (this.options.newRuleId ?? randomUUID)(), createdAt: new Date(this.now()).toISOString() };
      return { ...withMember(state, room, did), rules: [...rules, { rule, roomMove: true, owner: did, active: null, lastFiredAt: prior?.lastFiredAt ?? null }] };
    });
    return { token, threshold, windowMinutes: setting?.windowMinutes ?? null };
  }

  list(did: string, room: unknown): AlertRule[] {
    if (!validRoom(room)) throw new AlertError(400, "Supply a room to list its alerts.");
    return this.store.current.rules.filter((r) => !r.roomMove && r.owner === did && r.rule.room === room).map((r) => r.rule);
  }

  remove(did: string, id: string): Promise<void> {
    return this.store.update((state) => {
      const removed = state.rules.find((r) => !r.roomMove && r.owner === did && r.rule.id === id);
      if (!removed) throw new AlertError(404, "Alert rule not found.");
      return withoutRule(state, removed);
    });
  }

  inbox(did: string, since: number) {
    const state = this.store.current;
    const rooms = new Map(state.members.filter((m) => m.did === did && this.canAccessRoom(m.room, did)).map((m) => [m.room, m.after]));
    const entries: AlertEntry[] = [];
    for (const entry of state.entries) {
      const after = rooms.get(entry.node.roomId);
      if (after === undefined || entry.cursor <= Math.max(after, since)) continue;
      entries.push(entry);
      if (entries.length === INBOX_PAGE_SIZE) break;
    }
    return { entries, nextSince: entries.at(-1)?.cursor ?? since };
  }

  roomNodes(room: string, since: number): RoomNode[] {
    const { entries, scout } = this.store.current;
    return [...entries.filter((e) => e.node.roomId === room && e.node.lamport > since).map((e) => e.node),
      ...scout.posts.filter((n) => n.roomId === room && n.lamport > since)].sort((a, b) => a.lamport - b.lamport);
  }

  evaluate(): Promise<void> {
    return this.tick ??= this.poll().finally(() => { this.tick = undefined; });
  }

  private async priceSamples(): Promise<Map<string, Sample>> {
    const tokens = [...new Set(this.store.current.rules.map((r) => r.rule.token))].sort();
    const samples = new Map<string, Sample>();
    for (let i = 0; i < tokens.length; i += MAX_PRICE_ADDRESSES) {
      if (i) await wait(BATCH_SPACING_MS);
      const batch = tokens.slice(i, i + MAX_PRICE_ADDRESSES);
      try {
        const quote = await this.prices(batch);
        if (quote.stale) continue;
        const at = Date.parse(quote.asOf);
        if (!Number.isFinite(at) || at > this.now()) continue;
        for (const { address, priceUsd, liquidityUsd } of quote.prices) {
          if (batch.includes(address)) samples.set(address, { at, priceUsd, liquidityUsd });
        }
      } catch (error) { this.report(error); } // Other batches can still have fresh data.
    }
    return samples;
  }

  private async poll(): Promise<void> {
    const [samples, calls] = await Promise.all([this.priceSamples(), this.sweepCalls(
      Math.floor(this.now() / 1_000), this.store.current.scout.announcedCalls, this.canAccessRoom,
    ).catch((error: unknown) => { this.report(error); return []; })]);
    if (!samples.size && !calls.length) return;
    const fired: RoomNode[] = [];
    await this.store.update((state) => {
      const events: RoomEvent[] = calls.filter((row) => this.canAccessRoom(row.call.room, row.call.did)).map((row) => ({ kind: "resolution", row }));
      const next = samples.size ? this.applySamples(state, samples, events) : state;
      return this.deliver(next, events, this.now(), fired);
    });
    // At this point even a process exit before the first socket send leaves the same signed nodes in replay and inbox.
    const publish = this.options.publish ?? publishRoomNode;
    for (const node of fired) publish(node.roomId, node);
  }

  private applySamples(state: AlertState, samples: Map<string, Sample>, events: RoomEvent[]): AlertState {
    const windows = new Map<string, number>();
    const now = this.now();
    const rules = state.rules.map((stored) => {
      const { rule, active, lastFiredAt } = stored;
      const sample = samples.get(rule.token);
      if (!sample || sample.at < Date.parse(rule.createdAt)) return stored;
      if (!this.canAccessRoom(rule.room, stored.owner)) return stored;
      const history = state.history[rule.token] ?? [];
      if (sample.at <= (history.at(-1)?.at ?? -1)) return stored;
      windows.set(rule.token, Math.max(windows.get(rule.token) ?? 0, rule.windowMinutes ?? 0));
      const match = matchRule(rule, sample, history, stored.roomMove);
      if (!match || match.active === active) return stored;
      if (active !== false || !match.active || (lastFiredAt !== null && now - lastFiredAt < COOLDOWN_MS)) {
        return { ...stored, active: match.active };
      }
      if (stored.roomMove && match.reference) events.push({ kind: "move", rule, sample, reference: match.reference, history });
      else events.push({ kind: "alert", rule, sample, reference: match.reference });
      return { ...stored, active: true, lastFiredAt: now };
    });
    if (windows.size === 0) return state;
    const history = { ...state.history };
    for (const [token, minutes] of windows) {
      const sample = samples.get(token)!;
      const prior = (history[token] ?? []).filter((s) => s.at >= sample.at - minutes * MINUTE);
      history[token] = [...prior, sample].slice(-MAX_SAMPLES);
    }
    return { ...state, rules, history };
  }
}
