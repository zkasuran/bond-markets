import type { CallPayload } from "./spec.js";
import type { StoredCall } from "./store.js";

interface Fraction { n: bigint; d: bigint }

export function maturity(row: StoredCall): number {
  return row.blockTime + (row.call.horizon === "24h" ? 1 : 7) * 86_400;
}

/** Compare prices in common base units. Keep ratios exact until the final display rounding. */
export function callReturn(entry: string, price: string, direction: CallPayload["direction"]): Fraction {
  const [wholeEntry, fracEntry = ""] = entry.split(".");
  const [wholePrice, fracPrice = ""] = price.split(".");
  const width = Math.max(fracEntry.length, fracPrice.length);
  const start = BigInt(wholeEntry + fracEntry.padEnd(width, "0"));
  const end = BigInt(wholePrice + fracPrice.padEnd(width, "0"));
  return { n: (end - start) * (direction === "up" ? 100n : -100n), d: start };
}

function compare(a: Fraction, b: Fraction): number {
  const difference = a.n * b.d - b.n * a.d;
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
}

function sum(a: Fraction, b: Fraction): Fraction {
  // Add over the least common denominator. Repeated entries at the same price don't enlarge it.
  let x = a.d;
  let y = b.d;
  while (y !== 0n) [x, y] = [y, x % y];
  const scaleA = b.d / x;
  return { n: a.n * scaleA + b.n * (a.d / x), d: a.d * scaleA };
}

/** Round half away from zero. Receipts use eight fractional places and chat can request two. */
export function percent({ n, d }: Fraction, digits: 2 | 8 = 8): string {
  const scale = 10n ** BigInt(digits);
  const magnitude = n < 0n ? -n : n;
  const rounded = (magnitude * scale + d / 2n) / d;
  const fraction = (rounded % scale).toString().padStart(digits, "0").replace(/0+$/, "");
  return (n < 0n && rounded !== 0n ? "-" : "") + (rounded / scale) + (fraction ? `.${fraction}` : "");
}

interface CallerStats {
  caller: string; wallet: string; did: string; sgtMint: string | null;
  calls: number; resolved: number; wins: number; total: Fraction; best: Fraction | null;
}

export function rankCallers(rows: StoredCall[]) {
  // A verified Seeker claim also identifies that wallet's earlier calls in this room.
  const verified = new Map<string, string>();
  for (const row of rows) if (row.sgtMint) verified.set(row.call.caller, row.sgtMint);
  const groups = new Map<string, CallerStats>();
  for (const { call, entry, exit, sgtMint: attached } of rows) {
    const sgtMint = attached ?? verified.get(call.caller) ?? null;
    const caller = sgtMint ?? call.caller;
    const key = `${sgtMint ? "seeker" : "wallet"}:${caller}`;
    let group = groups.get(key);
    if (!group) {
      group = { caller, wallet: call.caller, did: call.did, sgtMint, calls: 0, resolved: 0, wins: 0, total: { n: 0n, d: 1n }, best: null };
      groups.set(key, group);
    }
    group.calls++;
    if (!exit) continue;
    const score = callReturn(entry.priceUsd, exit.priceUsd, call.direction);
    group.resolved++;
    if (score.n > 0n) group.wins++;
    group.total = sum(group.total, score);
    if (!group.best || compare(score, group.best) > 0) group.best = score;
  }
  const ranked = Array.from(groups.values(), (g) => ({
    ...g, average: g.resolved ? { n: g.total.n, d: g.total.d * BigInt(g.resolved) } : null,
  })).sort((a, b) => {
    // Even a negative resolved average ranks above an unscored caller.
    const byAverage = a.average && b.average ? compare(b.average, a.average) : Number(!!b.average) - Number(!!a.average);
    return byAverage || b.calls - a.calls || a.caller.localeCompare(b.caller, "en");
  });
  return ranked.map(({ caller, wallet, did, sgtMint, calls, resolved, wins, average, best }, i) => ({
    rank: i + 1, caller, wallet, did, sgtMint, calls, resolved, wins,
    hitRatePct: resolved ? percent({ n: BigInt(wins) * 100n, d: BigInt(resolved) }) : null,
    averageReturnPct: average && percent(average), bestReturnPct: best && percent(best),
  }));
}
