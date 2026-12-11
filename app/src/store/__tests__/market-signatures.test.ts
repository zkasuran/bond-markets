import { generateKeypair } from "../../identity/keys";
import { signNode, verifyNode } from "../../identity/sign";
import type { BondNode } from "../../model/node";
import { decideIngest, presentableOnRead } from "../guard";

// Include future wire kinds: an older phone must not grant legacy unsigned status to them.
const kinds = ["token_card", "call", "alert", "watch", "settle", "safety_card", "pnl_card", "stock_card", "room_digest"];

it.each(kinds)("requires a supported device signature to store or recover a %s", (kind) => {
  const signer = generateKeypair();
  const node: BondNode = { id: "receipt", roomId: "crew", parentId: null, createdAt: new Date(0).toISOString(),
    lamport: 1, author: { did: signer.did, displayName: "Crew", kind: "agent" }, type: kind as BondNode["type"], payload: {} };
  const signed = { ...node, sig: signNode(node, signer.secretKey) };
  // A PnL receipt also needs the wallet binding covered by pnl-card.test.ts.
  const signatureSuffices = kind !== "pnl_card";
  expect(decideIngest(undefined, signed)).toBe(signatureSuffices ? "store" : "reject");
  expect(presentableOnRead(signed)).toBe(signatureSuffices);
  for (const invalid of [node, { ...node, author: { ...node.author, did: "did:bond:legacy" } },
    { ...signed, payload: { amount: "2" } }, { ...signed, sig: { ...signed.sig, alg: "unknown" } },
    { ...signed, sig: { ...signed.sig, canon: "unknown" } }]) {
    expect(decideIngest(undefined, invalid as BondNode)).toBe("reject");
    expect(presentableOnRead(invalid as BondNode)).toBe(false);
  }
  expect(decideIngest(node, signed)).toBe(signatureSuffices ? "store" : "reject");
  expect(verifyNode(signed)).toBe("verified");
});
