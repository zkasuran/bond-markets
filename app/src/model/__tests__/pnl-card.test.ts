import { base64urlnopad } from "@scure/base";
import contract from "../../../../server/test/contracts/market-wallet-pnl.json";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "../../identity/keys";
import { signNode, verifyNode } from "../../identity/sign";
import { readMarketWalletPnl } from "../../market/contracts";
import { BINDING_CONTEXT, bindingMessageBytes, type BindingChallenge } from "../../solana/binding-proof";
import { MemoryStorage } from "../../store/memory";
import { isType } from "../messages";
import { type BondNode } from "../node";
import { type PnlCardPayload } from "../pnl-card";

function receipt() {
  const device = generateKeypair();
  const wallet = generateKeypair();
  const time = Date.parse(contract.asOf);
  const address = publicKeyToSolanaAddress(wallet.publicKey);
  const challenge: BindingChallenge = {
    context: BINDING_CONTEXT,
    version: 1,
    nonce: "test-binding",
    did: device.did,
    walletAddress: address,
    issuedAt: new Date(time - 10_000).toISOString(),
    expiresAt: new Date(time + 10_000).toISOString(),
  };
  const bytes = bindingMessageBytes(challenge);
  const node: BondNode<PnlCardPayload> = {
    id: "pnl-fixture",
    roomId: "room",
    parentId: null,
    lamport: 1,
    createdAt: contract.asOf,
    author: { did: device.did, kind: "human", displayName: "Trader" },
    type: "pnl_card",
    payload: {
      binding: {
        ...challenge,
        boundAt: challenge.issuedAt,
        walletSignature: base64urlnopad.encode(signBytes(bytes, wallet.secretKey)),
        didSignature: base64urlnopad.encode(signBytes(bytes, device.secretKey)),
      },
      snapshot: readMarketWalletPnl({ ...contract, address }),
    },
  };
  const sign = (value: BondNode) => ({ ...value, sig: signNode(value, device.secretKey) });
  return { node, sign };
}

it("admits a signed wallet snapshot for the member bound to it and deduplicates replay", async () => {
  const { node, sign } = receipt();
  const signed = sign(node);
  const storage = new MemoryStorage();
  await storage.appendMany([signed, signed]);
  expect(isType(signed, "pnl_card")).toBe(true);
  expect(await storage.nodesForRoom(node.roomId)).toStrictEqual([signed]);
});

it("refuses a re-signed card whose snapshot names a different wallet", async () => {
  const { node, sign } = receipt();
  const mismatched = sign({ ...node, payload: { ...node.payload, snapshot: contract } });
  const storage = new MemoryStorage();
  expect(verifyNode(mismatched)).toBe("verified");
  expect(isType(mismatched, "pnl_card")).toBe(false);
  await storage.append(mismatched);
  expect(await storage.nodesForRoom(node.roomId)).toEqual([]);
});

it("rejects a copied binding, an unsigned card, a broken wallet signature and an expired proof", async () => {
  const { node, sign } = receipt();
  const other = generateKeypair();
  const copied = { ...node, author: { ...node.author, did: other.did } };
  const broken = { ...node.payload.binding, walletSignature: node.payload.binding.didSignature };
  const storage = new MemoryStorage();
  await storage.appendMany([
    node,
    { ...copied, sig: signNode(copied, other.secretKey) },
    sign({ ...node, payload: { ...node.payload, binding: broken } }),
    sign({ ...node, createdAt: new Date(Date.parse(node.payload.binding.expiresAt) + 1).toISOString() }),
  ]);
  expect(await storage.nodesForRoom(node.roomId)).toEqual([]);
});
