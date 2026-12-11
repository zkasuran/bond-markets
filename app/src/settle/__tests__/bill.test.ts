import { base58 } from "@scure/base";
import { generateKeypair, publicKeyToSolanaAddress, type RawKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import type { PaymentPayload } from "../../model/messages";
import { createBill, isSettlePayload } from "../../model/settle";
import { USDC_DEVNET_MINT } from "../../solana/usdc-amount";
import { createSignedNode } from "../../state/engine";
import { billMembers, installment, settleProgress } from "../ledger";

const owner = generateKeypair();
const peer = generateKeypair();
const stranger = generateKeypair();
const author = (k: RawKeypair) => ({ did: k.did, kind: "human" as const, displayName: k.did.slice(-5) });
const recipient = publicKeyToSolanaAddress(owner.publicKey);
const fiat = { amount: "10.01", currency: "USD", rate: "3", asOf: "2026-12-11T12:10:45.000Z" };
const bill = createBill(fiat, recipient, [author(owner), author(peer)]);
const request = createSignedNode({ roomId: "room", parentId: null, author: author(owner), type: "settle", payload: bill, lamport: 1 }, owner.secretKey);

function receipt(amount: string, base: string, lamport: number, overrides?: Partial<PaymentPayload>, key = peer) {
  return createSignedNode({ roomId: request.roomId, parentId: request.id, author: author(key), type: "payment", lamport,
    payload: { cluster: "devnet", mint: USDC_DEVNET_MINT, asset: "USDC", decimals: 6, from: publicKeyToSolanaAddress(key.publicKey),
      to: recipient, amount: base, fiat: { ...fiat, amount }, settleId: request.id, status: "confirmed",
      signature: base58.encode(crypto.getRandomValues(new Uint8Array(64))), ...overrides },
  }, key.secretKey);
}

it("signs a conservative equal split and rejects edits to the amount or recipient", () => {
  expect(verifyNode(request)).toBe("verified");
  expect(bill.shares.map((s) => s.amount)).toEqual(["5.01", "5"]);
  const { shares } = settleProgress(request, [])!;
  expect(shares.map((s) => s.base)).toEqual([1_670_000n, 1_666_667n]);
  expect(settleProgress({ ...request, payload: { ...bill, recipient: publicKeyToSolanaAddress(peer.publicKey) } }, [])).toBeNull();
  expect(isSettlePayload({ ...bill, shares: [{ ...bill.shares[0], amount: "9" }, bill.shares[1]] })).toBe(false);
  expect(isSettlePayload({ ...bill, shares: [null] })).toBe(false);
});

it("validates selected custom amounts and member identities", () => {
  const two = [author(owner), author(peer)];
  const custom = createBill(fiat, recipient, two, ["0.10", "9.91"]);
  expect(custom.shares.map((s) => s.amount)).toEqual(["0.1", "9.91"]);
  expect(isSettlePayload(custom)).toBe(true);
  expect(() => createBill(fiat, recipient, two, ["5", "5"])).toThrow(/add up/);
  expect(() => createBill(fiat, recipient, [two[1], two[1]])).toThrow(/distinct/);
});

it("assigns rounding dust to a payable share even when the fiat portion alone rounds to zero", () => {
  const small = { ...fiat, amount: "0.04", rate: "25000" };
  const split = createBill(small, recipient, [author(peer), author(owner)], ["0.01", "0.03"]);
  const node = createSignedNode({ roomId: "room", parentId: null, author: author(owner), type: "settle", payload: split, lamport: 1 }, owner.secretKey);
  const { shares } = settleProgress(node, [])!;
  expect(shares.map((s) => s.base)).toEqual([1n, 1n]);
  expect(installment(shares[0], small, "0.01")).toEqual({ minor: 1n, base: 1n });
});

it("applies partial payments once in causal order and refuses overpayment without consuming the balance", () => {
  const part = receipt("1", "333333", 2);
  const replay = receipt("1", "333333", 3, { signature: part.payload.signature });
  const excess = receipt("4.01", "1336667", 4);
  const unsettled = settleProgress(request, [excess, replay, part])!.shares[1];
  expect(unsettled.paidMinor).toBe(100n);
  expect(unsettled.paidBase).toBe(333333n);
  expect(() => installment(unsettled, fiat, "4.01")).toThrow(/exceeds/);
  const final = receipt("4", "1333334", 5);
  const done = settleProgress(request, [final, excess, replay, part])!.shares[1];
  expect(done.paidMinor).toBe(done.minor);
  expect(done.paidBase).toBe(done.base);
  expect(done.receipts.map((r) => r.id)).toEqual([part.id, final.id]);
});

it("ignores unrelated, unsigned or mismatched claims", () => {
  const part = receipt("1", "333333", 2);
  const impostor = receipt("1", "333333", 3, undefined, stranger);
  const ignored = [
    impostor, { ...part, sig: undefined }, { ...part, roomId: "elsewhere" }, { ...part, parentId: null },
    receipt("1", "333333", 4, { settleId: "other" }), receipt("1", "333333", 5, { cluster: "mainnet-beta" }),
    receipt("1", "333333", 6, { status: "pending" }), receipt("1", "333333", 7, { mint: "SOL" }),
    receipt("1", "333334", 8), receipt("1", "333333", 9, { fiat: { ...fiat, amount: "1", rate: "9" } }),
    receipt("1", "333333", 10, { to: publicKeyToSolanaAddress(stranger.publicKey) }),
  ];
  expect(settleProgress(request, ignored)!.shares[1].paidBase).toBe(0n);
  expect(billMembers([author(owner)], [part, { ...impostor, sig: undefined }]).map((s) => s.did)).toEqual([owner.did, peer.did]);
});
