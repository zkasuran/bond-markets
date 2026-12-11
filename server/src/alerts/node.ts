import { createRoomSigner } from "../agent/room-signer.js";
import { MARKET_ATTRIBUTION } from "../market/types.js";
import { roomNodeId } from "../rooms/signed-node.js";
import type { AlertRule, Sample } from "./rules.js";

export function createAlertSigner() {
  const signNode = createRoomSigner("alerts");
  return (rule: AlertRule, sample: Sample, reference: Sample | null, now: number, cursor: number, lamport: number) => {
    const field = rule.kind === "liquidity_drop_pct" ? "liquidityUsd" : "priceUsd";
    return signNode({
      id: roomNodeId(cursor, rule.id), roomId: rule.room, parentId: null, lamport, createdAt: new Date(now).toISOString(),
      type: "alert" as const,
      payload: {
        ruleId: rule.id, kind: rule.kind, token: rule.token, threshold: rule.threshold, windowMinutes: rule.windowMinutes,
        priceUsd: sample.priceUsd, liquidityUsd: sample.liquidityUsd, asOf: new Date(sample.at).toISOString(),
        referenceUsd: reference?.[field] ?? null, referenceAt: reference && new Date(reference.at).toISOString(),
        attribution: MARKET_ATTRIBUTION,
      },
    });
  };
}

export type AlertNode = ReturnType<ReturnType<typeof createAlertSigner>>;
export interface AlertEntry { cursor: number; node: AlertNode }
