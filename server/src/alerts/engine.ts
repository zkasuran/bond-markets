import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { getMarketService, MAX_PRICE_ADDRESSES, type MarketService } from "../market/service.js";
import { publishRoomNode, roomLamport } from "../sync.js";
import { createAlertSigner, type AlertEntry, type AlertNode } from "./node.js";
import { AlertError, COOLDOWN_MS, matchRule, MAX_DEVICE_RULES, MAX_RULES, MAX_WINDOW_MINUTES, MINUTE, parseRule, validRoom, type AlertRule, type Sample } from "./rules.js";
import { AlertStore, MAX_ENTRIES, withMember, type AlertState } from "./store.js";

const MIN_INTERVAL_MS = 15_000; // The market service caches a price snapshot for 15 seconds.
const MAX_SAMPLES = 1 + MAX_WINDOW_MINUTES * MINUTE / MIN_INTERVAL_MS;
const BATCH_SPACING_MS = 250; // Stay below the market client's shared five-request-per-second budget.
const INBOX_PAGE_SIZE = 100;

interface AlertOptions {
  dataDir?: string;
  prices?: MarketService["prices"];
  now?: () => number;
  publish?: (room: string, node: AlertNode) => void;
  newRuleId?: () => string;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

export class AlertEngine {
  private readonly store: AlertStore;
  private readonly sign = createAlertSigner();
  private readonly interval: number;
  private readonly now: () => number;
  private readonly prices: MarketService["prices"];
  private readonly report: (error: unknown) => void;
  private canAccessRoom: (room: string, did: string) => boolean = () => true;
  private tick?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(private readonly options: AlertOptions = {}) {
    this.store = new AlertStore(options.dataDir ?? (process.env.DATA_DIR || process.env.STATE_DIRECTORY || "data"));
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
      if (state.rules.length >= MAX_RULES || state.rules.filter((r) => r.owner === did).length >= MAX_DEVICE_RULES) {
        throw new AlertError(429, "Alert rule capacity reached. Remove a rule before adding another.");
      }
      const enrolled = withMember(state, rule.room, did);
      return { ...enrolled, rules: [...state.rules, { rule, owner: did, active: null, lastFiredAt: null }] };
    });
    return rule;
  }

  list(did: string, room: unknown): AlertRule[] {
    if (!validRoom(room)) throw new AlertError(400, "Supply a room to list its alerts.");
    return this.store.current.rules.filter((r) => r.owner === did && r.rule.room === room).map((r) => r.rule);
  }

  remove(did: string, id: string): Promise<void> {
    return this.store.update((state) => {
      const removed = state.rules.find((r) => r.owner === did && r.rule.id === id);
      if (!removed) throw new AlertError(404, "Alert rule not found.");
      const rules = state.rules.filter((r) => r !== removed);
      const history = { ...state.history };
      if (!rules.some((r) => r.rule.token === removed.rule.token)) delete history[removed.rule.token];
      return { ...state, rules, history };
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

  roomNodes(room: string, since: number): AlertNode[] {
    return this.store.current.entries.filter((e) => e.node.roomId === room && e.node.lamport > since).map((e) => e.node);
  }

  evaluate(): Promise<void> {
    return this.tick ??= this.poll().finally(() => { this.tick = undefined; });
  }

  private async poll(): Promise<void> {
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
    if (samples.size === 0) return;
    const fired: AlertEntry[] = [];
    await this.store.update((state) => this.applySamples(state, samples, fired));
    // At this point even a process exit before the first socket send leaves the same signed nodes in replay and inbox.
    const publish = this.options.publish ?? publishRoomNode;
    for (const { node } of fired) publish(node.roomId, node);
  }

  private applySamples(state: AlertState, samples: Map<string, Sample>, fired: AlertEntry[]): AlertState {
    const windows = new Map<string, number>();
    const clocks = new Map<string, number>();
    const retainedClocks = new Map<string, number>();
    for (const { node } of state.entries) retainedClocks.set(node.roomId, node.lamport);
    const now = this.now();
    let cursor = state.cursor;
    const rules = state.rules.map((stored) => {
      const { rule, active, lastFiredAt } = stored;
      const sample = samples.get(rule.token);
      if (!sample || sample.at < Date.parse(rule.createdAt)) return stored;
      if (!this.canAccessRoom(rule.room, stored.owner)) return stored;
      const history = state.history[rule.token] ?? [];
      if (sample.at <= (history.at(-1)?.at ?? -1)) return stored;
      windows.set(rule.token, Math.max(windows.get(rule.token) ?? 0, rule.windowMinutes ?? 0));
      const match = matchRule(rule, sample, history);
      if (!match || match.active === active) return stored;
      if (active !== false || !match.active || (lastFiredAt !== null && now - lastFiredAt < COOLDOWN_MS)) {
        return { ...stored, active: match.active };
      }
      cursor = Math.max(cursor + 1, now);
      const last = clocks.get(rule.room) ?? Math.max(roomLamport(rule.room), retainedClocks.get(rule.room) ?? 0);
      const lamport = Math.max(cursor, last + 1);
      clocks.set(rule.room, lamport);
      fired.push({ cursor, node: this.sign(rule, sample, match.reference, now, cursor, lamport) });
      return { ...stored, active: true, lastFiredAt: now };
    });
    if (windows.size === 0) return state;
    const history = { ...state.history };
    for (const [token, minutes] of windows) {
      const sample = samples.get(token)!;
      const prior = (history[token] ?? []).filter((s) => s.at >= sample.at - minutes * MINUTE);
      history[token] = [...prior, sample].slice(-MAX_SAMPLES);
    }
    return { ...state, cursor, rules, history, entries: fired.length ? state.entries.concat(fired).slice(-MAX_ENTRIES) : state.entries };
  }
}
