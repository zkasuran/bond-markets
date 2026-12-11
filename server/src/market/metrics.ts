import { DatabaseSync, type StatementSync } from "node:sqlite";

const DEFAULT_MONTHLY_CREDITS = 500_000;
const REST_TENTHS = 10;
// Nine tenths per plan credit leaves the last 10% for foreground reads.
const OPTIONAL_TENTHS_PER_PLAN_CREDIT = 9;

interface Counters {
  restCalls: number;
  websocketMessages: number;
  cacheHits: number;
  cacheMisses: number;
}

interface MetricsOptions {
  filename?: string;
  monthlyCredits?: number;
  now?: () => number;
}

const empty: Counters = { restCalls: 0, websocketMessages: 0, cacheHits: 0, cacheMisses: 0 };
// The date index restricts the sum to at most 31 daily totals.
const monthRange = "day BETWEEN substr($day, 1, 7) || '-01' AND substr($day, 1, 7) || '-31'";
const monthlyTenths = `SELECT coalesce(sum(restCalls * ${REST_TENTHS} + websocketMessages), 0)
                       FROM market_usage WHERE ${monthRange}`;

function readLimit(override?: number): number {
  const raw = process.env.COINGECKO_MONTHLY_CREDITS?.trim();
  const limit = override ?? (raw ? Number(raw) : DEFAULT_MONTHLY_CREDITS);
  if ((override === undefined && raw && !/^\d+$/.test(raw)) || limit < 0 ||
      !Number.isSafeInteger(limit) || !Number.isSafeInteger(limit * REST_TENTHS)) {
    throw new Error("COINGECKO_MONTHLY_CREDITS must be a nonnegative whole number of credits.");
  }
  return limit;
}

function report(period: string, { restCalls, websocketMessages, cacheHits, cacheMisses }: Counters) {
  const lookups = cacheHits + cacheMisses;
  return {
    period, restCalls, websocketMessages, cacheHits, cacheMisses,
    cacheHitRate: lookups ? cacheHits / lookups : null,
    estimatedCredits: (restCalls * REST_TENTHS + websocketMessages) / REST_TENTHS,
  };
}

/** One row per UTC day. The guard and its debit share a single SQLite write statement. */
export class MarketMetrics {
  private readonly db: DatabaseSync;
  private readonly increment: StatementSync;
  private readonly headroom: StatementSync;
  private readonly days: StatementSync;
  private readonly monthlyCredits: number;
  private readonly ceilingTenths: number;
  private readonly now: () => number;

  constructor(options: MetricsOptions = {}) {
    this.monthlyCredits = readLimit(options.monthlyCredits);
    this.ceilingTenths = this.monthlyCredits * OPTIONAL_TENTHS_PER_PLAN_CREDIT;
    this.now = options.now ?? Date.now;
    this.db = new DatabaseSync(options.filename ?? ":memory:");
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS market_usage (
        day TEXT PRIMARY KEY, restCalls INTEGER NOT NULL, websocketMessages INTEGER NOT NULL,
        cacheHits INTEGER NOT NULL, cacheMisses INTEGER NOT NULL
      );`);
    this.increment = this.db.prepare(`INSERT INTO market_usage (day, restCalls, websocketMessages, cacheHits, cacheMisses)
      SELECT $day, $rest, $ws, $hit, $miss WHERE $ceiling IS NULL OR (${monthlyTenths}) + ${REST_TENTHS} <= $ceiling
      ON CONFLICT(day) DO UPDATE SET restCalls = restCalls + excluded.restCalls,
        websocketMessages = websocketMessages + excluded.websocketMessages,
        cacheHits = cacheHits + excluded.cacheHits, cacheMisses = cacheMisses + excluded.cacheMisses`);
    this.headroom = this.db.prepare(`SELECT (${monthlyTenths}) + ${REST_TENTHS} <= $ceiling AS allowed`);
    this.days = this.db.prepare(`SELECT * FROM market_usage WHERE ${monthRange}`);
  }

  private today(): string { return new Date(this.now()).toISOString().slice(0, 10); }

  canStartOptionalWork(): boolean {
    return this.headroom.get({ day: this.today(), ceiling: this.ceilingTenths })?.allowed === 1;
  }

  /** A refused attempt never reaches the provider and never increments the counter. */
  recordRestCall(optional = false): boolean {
    return this.increment.run({
      day: this.today(), rest: 1, ws: 0, hit: 0, miss: 0, ceiling: optional ? this.ceilingTenths : null,
    }).changes === 1;
  }

  recordWebsocketMessage(): void {
    this.increment.run({ day: this.today(), rest: 0, ws: 1, hit: 0, miss: 0, ceiling: null });
  }

  recordCacheLookup(fresh: boolean): void {
    this.increment.run({ day: this.today(), rest: 0, ws: 0, hit: Number(fresh), miss: Number(!fresh), ceiling: null });
  }

  snapshot() {
    const day = this.today();
    const rows = this.days.all({ day }) as unknown as (Counters & { day: string })[];
    const totals = { ...empty };
    for (const row of rows) {
      totals.restCalls += row.restCalls;
      totals.websocketMessages += row.websocketMessages;
      totals.cacheHits += row.cacheHits;
      totals.cacheMisses += row.cacheMisses;
    }
    const spentTenths = totals.restCalls * REST_TENTHS + totals.websocketMessages;
    return {
      day: report(day, rows.find((row) => row.day === day) ?? empty),
      month: report(day.slice(0, 7), totals),
      budget: {
        monthlyCredits: this.monthlyCredits,
        optionalCeilingCredits: this.ceilingTenths / REST_TENTHS,
        optionalPaused: spentTenths + REST_TENTHS > this.ceilingTenths,
      },
    };
  }

  close(): void { this.db.close(); }
}
