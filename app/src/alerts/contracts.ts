import { decodeTime } from "ulidx";
import { verifyNode } from "../identity/sign";
import {
  alertRecord, isAlertCondition, isAlertPayload, isAlertRoom, isAlertRuleId, isAlertTime, type AlertCondition, type AlertPayload,
} from "../model/alert";
import type { BondNode } from "../model/node";

export interface AlertInput extends AlertCondition { room: string }
export interface AlertRule extends AlertInput { id: string; createdAt: string }
export type AlertReceipt = BondNode<AlertPayload> & { type: "alert" };
export interface AlertEntry { cursor: number; node: AlertReceipt }
export interface AlertInbox { entries: AlertEntry[]; nextSince: number }

export const ALERT_INBOX_PAGE_SIZE = 100;
export const MAX_ALERT_RULES = 50;
export const MAX_ALERT_RECEIPTS = 10_000;

export function invalidAlertResponse(): Error {
  return new Error("Bond returned unreadable alert data. Try again shortly.");
}

export function isAlertCursor(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function readAlertRule(value: unknown): AlertRule {
  const rule = alertRecord(value);
  if (!rule || !isAlertCondition(rule) || !isAlertRuleId(rule.id) || !isAlertRoom(rule.room) || !isAlertTime(rule.createdAt)) {
    throw invalidAlertResponse();
  }
  return rule as unknown as AlertRule;
}

export function readAlertEntry(value: unknown): AlertEntry | null {
  const wire = alertRecord(value);
  if (!wire || wire.type !== "alert" || typeof wire.id !== "string" || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(wire.id) ||
    !isAlertRoom(wire.roomId) || wire.parentId !== null || !isAlertCursor(wire.lamport) || !isAlertTime(wire.createdAt) ||
    !isAlertPayload(wire.payload) || alertRecord(wire.author)?.kind !== "agent") return null;
  const node = wire as unknown as AlertReceipt;
  if (node.sig?.alg !== "ed25519" || node.sig.canon !== "jcs-v1" || verifyNode(node) !== "verified") return null;
  // Receipt ULIDs encode the delivery cursor. The room Lamport clock can be ahead of it.
  const cursor = decodeTime(node.id);
  return cursor > 0 ? { cursor, node } : null;
}

export function readAlertInbox(value: unknown, since: number): AlertInbox {
  const page = alertRecord(value);
  if (!page || !Array.isArray(page.entries) || page.entries.length > ALERT_INBOX_PAGE_SIZE) throw invalidAlertResponse();
  let cursor = since;
  const entries = page.entries.map((value: unknown) => {
    const entry = alertRecord(value);
    const verified = readAlertEntry(entry?.node);
    if (!verified || entry?.cursor !== verified.cursor || verified.cursor <= cursor) throw invalidAlertResponse();
    cursor = verified.cursor;
    return verified;
  });
  if (page.nextSince !== cursor) throw invalidAlertResponse();
  return { entries, nextSince: cursor };
}
