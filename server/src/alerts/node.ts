import { createHash, createHmac, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { base58Encode } from "../agent/skills.js";
import { MARKET_ATTRIBUTION } from "../market/types.js";
import { serverSecret } from "../secret.js";
import type { AlertRule, Sample } from "./rules.js";

// A ULID: the delivery cursor supplies the 48 timestamp bits. The rule ID supplies 80 entropy bits.
function nodeId(cursor: number, ruleId: string): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const entropy = createHash("sha256").update(ruleId).digest("hex").slice(0, 20);
  let bits = (BigInt(cursor) << 80n) | BigInt(`0x${entropy}`);
  let id = "";
  for (let i = 0; i < 26; i++) {
    id = alphabet[Number(bits & 31n)] + id;
    bits >>= 5n;
  }
  return id;
}

export function createAlertSigner() {
  // Isolate the agent identity from session MACs and from payment wallets.
  const seed = createHmac("sha256", serverSecret()).update("bond:alerts:ed25519:v1").digest();
  const key = createPrivateKey({
    format: "der", type: "pkcs8", key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
  });
  const raw = createPublicKey(key).export({ format: "jwk" }).x!;
  const did = "did:key:z" + base58Encode(Buffer.concat([Buffer.from([0xed, 1]), Buffer.from(raw, "base64url")]));
  const author = { kind: "agent", displayName: "Bond Alerts", did } as const;

  return (rule: AlertRule, sample: Sample, reference: Sample | null, now: number, cursor: number, lamport: number) => {
    const field = rule.kind === "liquidity_drop_pct" ? "liquidityUsd" : "priceUsd";
    const node = {
      id: nodeId(cursor, rule.id), roomId: rule.room, parentId: null, lamport, createdAt: new Date(now).toISOString(),
      type: "alert" as const,
      payload: {
        ruleId: rule.id, kind: rule.kind, token: rule.token, threshold: rule.threshold, windowMinutes: rule.windowMinutes,
        priceUsd: sample.priceUsd, liquidityUsd: sample.liquidityUsd, asOf: new Date(sample.at).toISOString(),
        referenceUsd: reference?.[field] ?? null, referenceAt: reference && new Date(reference.at).toISOString(),
        attribution: MARKET_ATTRIBUTION,
      },
    };
    // Bond's jcs-v1 signed subset flattens the author fields. All keys in these records are non-numeric.
    const subset = { ...node, authorDid: did, authorKind: author.kind, authorDisplayName: author.displayName };
    const canonical = JSON.stringify(subset, (_key, value: unknown) => {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
      const record = value as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((name) => [name, record[name]]));
    });
    const digest = createHash("sha256").update(canonical).digest();
    const sig = { alg: "ed25519", canon: "jcs-v1", signer: did, sig: sign(null, digest, key).toString("base64url") } as const;
    return { ...node, author, sig };
  };
}

export type AlertNode = ReturnType<ReturnType<typeof createAlertSigner>>;
export interface AlertEntry { cursor: number; node: AlertNode }
