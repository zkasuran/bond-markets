const DAY_MS = 24 * 60 * 60_000;
const MAX_RECENT_WINDOW_MS = 36 * 60 * 60_000;

function zonedClock(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  });
}

export function digestTimeZone(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(input)) return null;
  try { return zonedClock(input).resolvedOptions().timeZone; } catch { return null; }
}

/** Send at or after 08:00 local time, allowing a restart to catch up until noon. */
export function morningDate(now: number, timeZone: string): string | null {
  const parts = Object.fromEntries(zonedClock(timeZone).formatToParts(now).map(({ type, value }) => [type, value]));
  const hour = Number(parts.hour);
  return hour >= 8 && hour < 12 ? `${parts.year}-${parts.month}-${parts.day}` : null;
}

/** Consecutive digests have no gaps or overlaps, even when a DST change shifts the morning. */
export function windowStart(now: number, previous: number | null): number {
  return previous !== null && previous < now && now - previous <= MAX_RECENT_WINDOW_MS ? previous : now - DAY_MS;
}
