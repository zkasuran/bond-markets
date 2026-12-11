import { createHash, createHmac, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { base58Encode } from "../agent/skills.js";
import { serverSecret } from "../secret.js";

/** A ULID with a 48-bit Unix millisecond prefix and 80 bits derived from entropy. */
export function roomNodeId(at: number, entropy: string): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const hash = createHash("sha256").update(entropy).digest("hex").slice(0, 20);
  let bits = (BigInt(at) << 80n) | BigInt(`0x${hash}`);
  let id = "";
  for (let i = 0; i < 26; i++) {
    id = alphabet[Number(bits & 31n)] + id;
    bits >>= 5n;
  }
  return id;
}

interface RoomNodeFields {
  id: string;
  roomId: string;
  parentId: string | null;
  lamport: number;
  createdAt: string;
  type: string;
  payload: object;
}

interface Author {
  kind: "agent" | "human";
  did: string;
  displayName: string;
}

/** jcs-v1 for root nodes with checked payloads whose object keys are non-numeric. */
export function roomNodeDigest({ id, roomId, parentId, lamport, createdAt, type, payload }: RoomNodeFields, author: Author) {
  const subset = { id, roomId, parentId, lamport, createdAt, type, payload,
    authorDid: author.did, authorKind: author.kind, authorDisplayName: author.displayName };
  const canonical = JSON.stringify(subset, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((name) => [name, record[name]]));
  });
  return createHash("sha256").update(canonical).digest();
}

export function serverRoomAuthor(displayName: string, domain: string) {
  const seed = createHmac("sha256", serverSecret()).update(domain).digest();
  const key = createPrivateKey({
    format: "der", type: "pkcs8", key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
  });
  const raw = createPublicKey(key).export({ format: "jwk" }).x!;
  const did = "did:key:z" + base58Encode(Buffer.concat([Buffer.from([0xed, 1]), Buffer.from(raw, "base64url")]));
  const author = { kind: "agent", displayName, did } as const;
  return <T extends RoomNodeFields>(node: T) => {
    const digest = roomNodeDigest(node, author);
    const sig = { alg: "ed25519", canon: "jcs-v1", signer: did, sig: sign(null, digest, key).toString("base64url") } as const;
    return { ...node, author, sig };
  };
}
