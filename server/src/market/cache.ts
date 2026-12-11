import { MarketError, runOptionalMarketWork } from "./client.js";
import type { MarketMetrics } from "./metrics.js";

const MAX_CACHE_ENTRIES = 128;
const MAX_PENDING_LOADS = 16;
export const MAX_STALE_AGE_MS = 10 * 60 * 1_000;

interface Entry<T> {
  value: T;
  fetchedAt: number;
}

export interface CachedValue<T> {
  value: T;
  asOf: string;
  stale: boolean;
}

interface MarketCacheOptions {
  maxEntries?: number;
  maxPending?: number;
  now?: () => number;
  metrics?: MarketMetrics;
  optionalRefresh?: boolean;
}

function cachedValue<T>(entry: Entry<T>, stale: boolean): CachedValue<T> {
  return { value: entry.value, asOf: new Date(entry.fetchedAt).toISOString(), stale };
}

export class MarketCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly pending = new Map<string, Promise<CachedValue<T>>>();
  private readonly maxEntries: number;
  private readonly maxPending: number;
  private readonly now: () => number;

  constructor(private readonly options: MarketCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? MAX_CACHE_ENTRIES;
    this.maxPending = options.maxPending ?? MAX_PENDING_LOADS;
    this.now = options.now ?? Date.now;
  }

  async get(key: string, ttlMs: number, load: () => Promise<T>): Promise<CachedValue<T>> {
    const entry = this.entries.get(key);
    const age = entry ? this.now() - entry.fetchedAt : Infinity;
    if (entry) {
      // Touch on lookup so insertion order is also least-recently-used order.
      this.entries.delete(key);
      if (age <= MAX_STALE_AGE_MS) {
        this.entries.set(key, entry);
        if (age < ttlMs) {
          this.options.metrics?.recordCacheLookup(true);
          return cachedValue(entry, false);
        }
      }
    }

    this.options.metrics?.recordCacheLookup(false);
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.pending.size >= this.maxPending) {
      if (entry && age <= MAX_STALE_AGE_MS) return cachedValue(entry, true);
      throw new MarketError("rate_limited");
    }

    const refresh = Promise.resolve().then(async () => {
      try {
        const value = this.options.optionalRefresh ? await runOptionalMarketWork(load, this.options.metrics) : await load();
        const next = { value, fetchedAt: this.now() };
        this.entries.delete(key);
        this.entries.set(key, next);
        if (this.entries.size > this.maxEntries) {
          const oldest = this.entries.keys().next();
          if (!oldest.done) this.entries.delete(oldest.value);
        }
        return cachedValue(next, false);
      } catch (error) {
        if (error instanceof MarketError) {
          if (error.code === "bad_request" || error.code === "not_found" || error.code === "no_candle") {
            this.entries.delete(key);
          } else if (entry && this.now() - entry.fetchedAt <= MAX_STALE_AGE_MS) {
            return cachedValue(entry, true);
          }
        }
        throw error;
      }
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, refresh);
    return refresh;
  }
}
