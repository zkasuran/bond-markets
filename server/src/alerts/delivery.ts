import { roomLamport } from "../sync.js";
import { createAlertSigner, type AlertEntry, type AlertNode } from "./node.js";
import type { AlertRule, Sample } from "./rules.js";
import { createScoutSigner, SCOUT_DAILY_POSTS, type ScoutEvent, type ScoutNode } from "./scout.js";
import { MAX_ENTRIES, type AlertState } from "./store.js";

export type RoomEvent = ScoutEvent | { kind: "alert"; rule: AlertRule; sample: Sample; reference: Sample | null };
export type RoomNode = AlertNode | ScoutNode;

/** Prepare one atomic snapshot. Only the committed nodes are subsequently sent to sockets. */
export function createRoomDelivery() {
  const signAlert = createAlertSigner();
  const signScout = createScoutSigner();
  return (state: AlertState, events: readonly RoomEvent[], now: number, fired: RoomNode[]): AlertState => {
    if (!events.length) return state;
    const day = Math.floor(now / 86_400_000);
    const { scout } = state;
    const counts = new Map(day === scout.day ? scout.counts : []);
    const announced = new Set(scout.announcedCalls);
    const alerts: AlertEntry[] = [];
    const posts: ScoutNode[] = [];
    let cursor = state.cursor;
    const clocks = new Map<string, number>();
    for (const { node } of state.entries) clocks.set(node.roomId, node.lamport);
    for (const node of scout.posts) clocks.set(node.roomId, Math.max(clocks.get(node.roomId) ?? 0, node.lamport));

    for (const event of events) {
      const room = event.kind === "resolution" ? event.row.call.room : event.rule.room;
      if (event.kind !== "alert") {
        const count = counts.get(room) ?? 0;
        if (day < scout.day || count >= SCOUT_DAILY_POSTS) continue;
        if (event.kind === "resolution") {
          if (announced.has(event.row.signature)) continue;
          announced.add(event.row.signature);
        }
        counts.set(room, count + 1);
      }
      cursor = Math.max(cursor + 1, now);
      const lamport = Math.max(cursor, (clocks.get(room) ?? 0) + 1, roomLamport(room) + 1);
      clocks.set(room, lamport);
      if (event.kind === "alert") {
        const node = signAlert(event.rule, event.sample, event.reference, now, cursor, lamport);
        alerts.push({ cursor, node });
        fired.push(node);
      } else {
        const node = signScout(room, event, now, cursor, lamport);
        posts.push(node);
        fired.push(node);
      }
    }
    if (!fired.length) return state;
    return { ...state, cursor,
      entries: alerts.length ? state.entries.concat(alerts).slice(-MAX_ENTRIES) : state.entries,
      scout: posts.length ? { posts: scout.posts.concat(posts).slice(-MAX_ENTRIES), announcedCalls: [...announced], day, counts: [...counts] } : scout,
    };
  };
}
