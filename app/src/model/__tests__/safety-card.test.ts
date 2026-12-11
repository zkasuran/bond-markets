import fixture from "../../../../server/test/contracts/market-safety.json";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { MAX_SAFETY_REASONS, readMarketSafety } from "../../market/contracts";
import { createSignedNode } from "../../state/engine";
import { MemoryStorage } from "../../store/memory";
import { isType, isValidPayload } from "../messages";
import { safetyCardSnapshot } from "../safety-card";

const report = readMarketSafety(fixture);
const snapshot = safetyCardSnapshot(report)!;

it.each([
  ["ok", "No sell restriction was flagged."],
  ["caution", fixture.reasons[0].text],
  ["danger", "Someone can lock accounts holding this token."],
  ["unknown", "It is not known whether buyers can sell."],
] as const)("signs and reads a %s snapshot and detects an altered verdict or reason", async (verdict, text) => {
  const { did, secretKey } = generateKeypair();
  const payload = safetyCardSnapshot({ ...report, verdict, stale: true, reasons: [{ code: "sell_check", level: verdict, text, value: null }] });
  expect(payload).toEqual({
    address: report.address, symbol: report.symbol, snapshotAt: report.asOf, stale: true, verdict,
    reasons: [{ code: "sell_check", level: verdict, text }],
  });
  const node = createSignedNode({
    roomId: "crew", parentId: null, lamport: 1, author: { did, kind: "human", displayName: "Mira" },
    type: "safety_card", payload: payload!,
  }, secretKey);
  const wire = JSON.parse(JSON.stringify(node));
  expect(isType(wire, "safety_card")).toBe(true);
  expect(verifyNode(wire)).toBe("verified");

  const log = new MemoryStorage();
  for (const change of [
    { verdict: verdict === "ok" ? "danger" : "ok" },
    { reasons: [{ ...wire.payload.reasons[0], text: "Edited reason" }] },
    { snapshotAt: new Date(0).toISOString() },
    { stale: false },
  ]) {
    const altered = { ...wire, payload: { ...wire.payload, ...change } };
    expect(verifyNode(altered)).toBe("tampered");
    await log.append(altered);
  }
  expect(await log.nodesForRoom("crew")).toEqual([]);
  await log.append(wire);
  expect(await log.nodesForRoom("crew")).toEqual([wire]);
});

it.each([
  { verdict: "safe" }, { address: "arbitrary" }, { snapshotAt: "2026-02-30T00:00:00.000Z" }, { stale: 0 },
  { symbol: "\u202eJUP" }, { reasons: null }, { reasons: [null] }, { reasons: Array(1) },
  { reasons: Array(MAX_SAFETY_REASONS + 1).fill(snapshot.reasons[0]) },
  { reasons: [snapshot.reasons[0], snapshot.reasons[0]] },
  { reasons: [{ ...snapshot.reasons[0], code: "liquidity\n" }] },
  { reasons: [{ ...snapshot.reasons[0], level: "high" }] },
  { reasons: [{ ...snapshot.reasons[0], text: "a".repeat(513) }] },
])("keeps a malformed safety snapshot inert: %j", (change) => {
  expect(isValidPayload("safety_card", { ...snapshot, ...change })).toBe(false);
});

it("keeps reason order and shares a report whose symbol is missing", () => {
  expect(safetyCardSnapshot({ ...report, symbol: null })).toEqual({
    ...snapshot, symbol: null,
    reasons: report.reasons.map(({ code, text, level }) => ({ code, text, level })),
  });
});
