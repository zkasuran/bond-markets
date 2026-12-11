import type { AlertEngine } from "../alerts/engine.js";
import { MINUTE } from "../alerts/rules.js";
import { maturity } from "../calls/score.js";
import { CallStore, callDataDir, type StoredCall } from "../calls/store.js";
import { getMarketMetrics, MarketError, runOptionalMarketWork } from "../market/client.js";
import type { PriceAt } from "../market/history.js";
import type { MarketMetrics } from "../market/metrics.js";
import { getMarketService, MAX_PRICE_ADDRESSES, type MarketService } from "../market/service.js";
import type { RoomInvites } from "../rooms/invites.js";
import { publishRoomNode, roomLamport } from "../sync.js";
import { createDigestSigner, digestPayload, type DigestNode } from "./node.js";
import { morningDate, windowStart } from "./schedule.js";
import { DigestStore, type DigestSettings } from "./store.js";
import { readWatchEdits } from "./watch.js";

const ROOMS_PER_TICK = 4;
const CALL_LOOKUPS_PER_TICK = 4;
const CALL_LOOKUPS_PER_ROOM = 2;

export interface DigestOptions {
  filename?: string;
  now?: () => number;
  market?: Pick<MarketService, "prices" | "trending" | "priceAt"> & { metrics?: MarketMetrics };
  calls?: CallStore;
  intervalMs?: number;
  publish?: (roomId: string, node: DigestNode) => void;
}

export class RoomDigests {
  private readonly store: DigestStore;
  private readonly now: () => number;
  private readonly market: NonNullable<DigestOptions["market"]>;
  private readonly metrics: MarketMetrics;
  private readonly calls: CallStore;
  private readonly sign = createDigestSigner();
  private tick?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(private readonly invites: RoomInvites, private readonly alerts: Pick<AlertEngine, "roomNodes">,
    private readonly options: DigestOptions = {}) {
    this.store = new DigestStore(options.filename);
    this.now = options.now ?? Date.now;
    this.market = options.market ?? getMarketService();
    this.metrics = this.market.metrics ?? getMarketMetrics();
    this.calls = options.calls ?? new CallStore(callDataDir());
  }

  start(report: (error: unknown) => void): void {
    if (this.timer) return;
    const run = () => { void this.evaluate().catch(report); };
    this.timer = setInterval(run, this.options.intervalMs ?? MINUTE).unref();
    run();
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    try { await this.tick; } finally { this.store.close(); }
  }

  preference(roomId: string) {
    const timeZone = this.store.settings(roomId)?.timeZone ?? null;
    return { enabled: timeZone !== null, timeZone };
  }

  configure(roomId: string, ownerDid: string, timeZone: string | null, edits: unknown[] = []) {
    const watch = readWatchEdits(roomId, edits, (did) => this.invites.canSync(roomId, did));
    this.store.configure(roomId, ownerDid, timeZone, watch);
    return this.preference(roomId);
  }

  watchEnabled(roomId: string): boolean { return this.preference(roomId).enabled; }

  receiveWatch(roomId: string, sender: string, edits: unknown[]): void {
    if (!this.watchEnabled(roomId) || !this.invites.canSync(roomId, sender)) return;
    this.store.updateWatch(roomId, readWatchEdits(roomId, edits, (did) => this.invites.canSync(roomId, did)));
  }

  roomNodes(roomId: string): DigestNode[] { return this.store.roomNodes(roomId, this.now()); }

  evaluate(): Promise<void> {
    return this.tick ??= runOptionalMarketWork(() => this.deliver(), this.metrics)
      .catch((error: unknown) => {
        if (!(error instanceof MarketError) || error.code !== "budget_paused") throw error;
      })
      .finally(() => { this.tick = undefined; });
  }

  private async deliver(): Promise<void> {
    const now = this.now();
    const dates = new Map<string, string | null>();
    const due: { settings: DigestSettings; day: string; timeZone: string }[] = [];
    for (const settings of this.store.enabledRooms()) {
      const { timeZone, lastDay } = settings;
      if (!timeZone || !this.invites.ownerDid(settings.roomId)) continue;
      if (!dates.has(timeZone)) dates.set(timeZone, morningDate(now, timeZone));
      const day = dates.get(timeZone);
      if (!day || (lastDay && lastDay >= day)) continue;
      due.push({ settings, day, timeZone });
      if (due.length === ROOMS_PER_TICK) break;
    }
    if (!due.length) return;

    const trending = await current(this.market.trending(), this.metrics);
    let lookups = CALL_LOOKUPS_PER_TICK;
    const closes = new Map<string, PriceAt | null>();
    for (const { settings, day, timeZone } of due) {
      const { roomId } = settings;
      if (this.store.settings(roomId)?.revision !== settings.revision) continue;
      const watched = this.store.watched(roomId);
      const priced = watched.slice(0, MAX_PRICE_ADDRESSES);
      const quote = priced.length ? await current(this.market.prices(priced.map(({ address }) => address)), this.metrics) : null;
      if (this.store.settings(roomId)?.revision !== settings.revision) continue;
      const since = windowStart(now, settings.lastAt);
      const roomNodes = this.alerts.roomNodes(roomId, 0);
      const alerts = roomNodes.filter((node) => node.type === "alert");
      const calls = await this.resolveCalls(roomId, now, async (row) => {
        const at = maturity(row);
        const key = `${row.call.token}:${at}`;
        if (closes.has(key)) return closes.get(key) ?? null;
        if (!lookups) return null;
        lookups--;
        const result = await optionalMarket(this.market.priceAt(row.call.token, at));
        closes.set(key, result);
        return result;
      });
      const payload = digestPayload({ day, timeZone, since, now, watched: priced, watchedCount: watched.length,
        quote, calls, alerts, trending });
      const latestNode = roomNodes.at(-1)?.lamport ?? 0;
      const lamport = Math.max(now, 1 + Math.max(roomLamport(roomId), settings.lastLamport, latestNode));
      const node = this.sign(roomId, lamport, now, payload);
      if (this.store.publish(settings, day, now, node)) (this.options.publish ?? publishRoomNode)(roomId, node);
    }
  }

  private async resolveCalls(roomId: string, now: number, lookup: (row: StoredCall) => Promise<PriceAt | null>) {
    const rows = this.calls.list(roomId);
    const due = rows.filter((row) => !row.exit && maturity(row) * 1_000 <= now - MINUTE)
      .sort((a, b) => maturity(b) - maturity(a));
    const closes = new Map<string, PriceAt>();
    for (const row of due.slice(0, CALL_LOOKUPS_PER_ROOM)) {
      const close = await lookup(row);
      if (close) closes.set(row.signature, close);
    }
    return closes.size ? this.calls.settle(roomId, closes, now) : rows;
  }
}

async function optionalMarket<T>(read: Promise<T>): Promise<T | null> {
  try { return await read; } catch (error) {
    if (error instanceof MarketError && error.code !== "budget_paused") return null;
    throw error;
  }
}

async function current<T extends { stale: boolean }>(read: Promise<T>, metrics: MarketMetrics): Promise<T | null> {
  const result = await optionalMarket(read);
  // A denied refresh can return a stale snapshot. Leave this digest pending when it needs a fresh one.
  if (result?.stale && !metrics.canStartOptionalWork()) throw new MarketError("budget_paused");
  return result?.stale ? null : result;
}
