import { base58 } from "@scure/base";
import { generateKeypair, publicKeyToSolanaAddress } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { createBill } from "../../model/settle";
import { isType } from "../../model/messages";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";
import { billMemo, settleProgress } from "../ledger";
import fixture from "../../../../server/test/contracts/market-fiat.json";
import { toBaseUnits, USDC_DEVNET_MINT, USDC_MAINNET_MINT } from "../../solana/usdc-amount";
import { MEMO_PROGRAM } from "../../solana/confirm";
import { readLatestBlockhash } from "../../solana/rpc";

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@solana/web3.js", () => ({
  PublicKey: class {
    readonly value: string;
    constructor(value: string) { this.value = value; }
    toBase58() { return this.value; }
  },
  TransactionInstruction: class { constructor(props: object) { Object.assign(this, props); } },
}));
jest.mock("../../solana/config", () => ({ getConnection: (...args: unknown[]) => mockRpc(...args) }));
jest.mock("../../solana/usdc", () => ({ buildUsdcTransfer: (...args: unknown[]) => mockBuild(...args) }));
jest.mock("../../solana/wallet", () => ({ signAndSendTransaction: (...args: unknown[]) => mockSign(...args) }));
jest.mock("../../solana/store", () => ({ useWallet: { getState: () => mockWallet } }));
jest.mock("../../protection/gate", () => ({ requireAuth: (...args: unknown[]) => mockGate(...args) }));
jest.mock("../../utils/network-state", () => ({ isOffline: () => mockOffline }));

let mockOffline = false;
const mockWallet = { connectedAddress: "", authToken: "test" };
const mockConnection = { confirmTransaction: jest.fn(), getParsedTransaction: jest.fn(), getEpochInfo: jest.fn(), getSignatureStatus: jest.fn() };
const mockRpc = jest.fn();
const mockSign = jest.fn();
const mockBuild = jest.fn();
const mockGate = jest.fn();
const fiat = { currency: "INR", rate: fixture.rates.inr.usdc, asOf: fixture.asOf, amount: "500" };
const roomId = "room";
const room = () => useBond.getState().nodes[roomId];
const owner = generateKeypair();
const peer = generateKeypair();
const people = [owner, peer].map((key, i) => ({ did: key.did, displayName: `Person ${i + 1}`, kind: "human" as const,
  role: "member" as const, joinedAt: fiat.asOf }));
const to = publicKeyToSolanaAddress(owner.publicKey);
const from = publicKeyToSolanaAddress(peer.publicKey);
const signature = base58.encode(crypto.getRandomValues(new Uint8Array(64)));
const tx = { recentBlockhash: "block", add: jest.fn() };

function seat(index: number) {
  mockWallet.connectedAddress = [to, from][index];
  useBond.setState({ identity: people[index], secretKey: [owner, peer][index].secretKey });
}

function transfer(base: string, memo?: string, mint: string = USDC_DEVNET_MINT) {
  const balance = (owner: string, amount: string) => ({ owner, mint, uiTokenAmount: { amount } });
  return { meta: { err: null, preTokenBalances: [balance(from, base)], postTokenBalances: [balance(to, base)] },
    transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: { toBase58: () => from }, signer: true }],
      instructions: memo ? [{ programId: { toBase58: () => MEMO_PROGRAM }, parsed: memo }] : [] } } };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockOffline = false;
  useBond.setState({ storage: new MemoryStorage(), transactionCluster: "devnet", nodes: { [roomId]: [] }, members: { [roomId]: people } });
  seat(1);
  mockGate.mockResolvedValue({ ok: true });
  mockRpc.mockReturnValue(mockConnection);
  mockBuild.mockImplementation(async (_c, _f, _t, amount) => ({ amountBaseUnits: toBaseUnits(amount), transaction: tx, lastValidBlockHeight: 42 }));
  mockSign.mockResolvedValue(signature);
  mockConnection.confirmTransaction.mockResolvedValue({ value: { err: null } });
  mockConnection.getParsedTransaction.mockResolvedValue(transfer("5410084"));
  mockConnection.getEpochInfo.mockResolvedValue({ absoluteSlot: 500, blockHeight: 101 });
  mockConnection.getSignatureStatus.mockResolvedValue({ context: { slot: 505 }, value: { confirmationStatus: "finalized", err: null } });
});

const send = () => useBond.getState().sendPayment(roomId, null, to, "5.410084", "Lunch", { fiat });

it.each([
  [-3, "Payment cancelled"],
  ["Session not established: Local association cancelled by user", "Payment cancelled"],
  ["ERROR_WALLET_NOT_FOUND", "Install a Mobile Wallet Adapter wallet"],
  ["ERROR_SESSION_CLOSED", "Check wallet activity before trying again"],
])("stops after a wallet failure (%s) without re-signing or claiming a receipt", async (code, message) => {
  mockSign.mockRejectedValueOnce({ code });
  await expect(send()).rejects.toThrow(message);
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(mockConnection.confirmTransaction).not.toHaveBeenCalled();
  expect(room()).toHaveLength(0);
});

it("backs off payment preparation on an RPC failure and never opens the wallet", async () => {
  const getLatestBlockhash = jest.fn().mockRejectedValue(new Error("RPC unavailable"));
  mockBuild.mockImplementationOnce(() => readLatestBlockhash({ getLatestBlockhash }));
  await expect(send()).rejects.toThrow("Could not reach Solana");
  expect(getLatestBlockhash).toHaveBeenCalledTimes(2);
  expect(mockSign).not.toHaveBeenCalled();
  expect(room()).toHaveLength(0);
});

it("keeps a submitted receipt through airplane mode and checks it after reconnecting without a second signature", async () => {
  mockOffline = true;
  await expect(send()).rejects.toThrow("You're offline");
  expect(mockGate).not.toHaveBeenCalled();
  expect(mockBuild).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();

  mockOffline = false;
  mockSign.mockImplementationOnce(async () => { mockOffline = true; return signature; });
  await expect(send()).rejects.toThrow("Transfer submitted. Turn off airplane mode");
  expect(mockConnection.confirmTransaction).not.toHaveBeenCalled();
  expect(room()).toHaveLength(0);
  const storage = useBond.getState().storage!;
  const key = `bond.payment.${peer.did}.${roomId}.direct`;
  expect(await storage.getItem(key)).toMatchObject({ payload: { signature, status: "pending" } });

  await expect(send()).rejects.toThrow("Transfer submitted");
  expect(mockConnection.getSignatureStatus).not.toHaveBeenCalled();
  mockOffline = false;
  await expect(send()).resolves.toMatchObject({ payload: { signature, status: "confirmed" } });
  expect(mockConnection.getSignatureStatus).toHaveBeenCalledWith(signature, { searchTransactionHistory: true });
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(await storage.getItem(key)).toBeNull();
  expect(room()).toHaveLength(1);
});

it("leaves a declined bill request unsigned", async () => {
  seat(0);
  mockGate.mockResolvedValueOnce({ ok: false, outcome: "cancelled" });
  await expect(useBond.getState().postSettle(roomId, null, createBill(fiat, to, people))).rejects.toThrow("Signing was not approved");
  expect(await useBond.getState().storage!.nodesForRoom(roomId)).toEqual([]);
});

it("records the displayed quote and exact net transfer only after authorization and confirmation", async () => {
  mockGate.mockResolvedValueOnce({ ok: false, outcome: "no_pin" });
  await expect(send()).rejects.toThrow(/PIN/);
  expect(mockBuild).not.toHaveBeenCalled();
  const node = await send();
  expect(mockGate).toHaveBeenCalledWith("spend", { amountUsdc: 5.410084 });
  expect(mockSign).toHaveBeenCalledWith(tx, { authToken: mockWallet.authToken, chain: "solana:devnet" });
  expect(node.payload).toMatchObject({ fiat, signature, cluster: "devnet", amount: "5410084", from, to, status: "confirmed" });
  expect(verifyNode(node)).toBe("verified");
  expect(await useBond.getState().storage!.nodesForRoom(roomId)).toEqual([node]);
});

it("signs a bill then lets only the selected peer pay the remaining share with its memo", async () => {
  seat(0);
  const request = await useBond.getState().postSettle(roomId, null, createBill(fiat, to, people));
  expect(verifyNode(request)).toBe("verified");
  const details = { settleId: request.id, fiat: { ...fiat, amount: "250" } };
  const repay = () => useBond.getState().sendPayment(roomId, request.id, to, "2.705042", undefined, details);
  await expect(repay()).rejects.toThrow(/remaining/);
  seat(1);
  const memo = billMemo(request, peer.did);
  mockConnection.getParsedTransaction.mockResolvedValueOnce(transfer("2705042", "a different bill"));
  await expect(repay()).rejects.toThrow(/this member's bill/);
  expect(room()).toEqual([request]);
  mockConnection.getParsedTransaction.mockResolvedValue(transfer("2705042", memo));
  const payment = await repay();
  expect(tx.add.mock.lastCall![0].data.toString("utf8")).toBe(memo);
  expect(payment.parentId).toBe(request.id);
  expect(isType(payment, "payment") && payment.payload.settleId).toBe(request.id);
  expect(settleProgress(request, room())!.shares[1].paidBase).toBe(2705042n);
  await expect(repay()).rejects.toThrow(/exceeds/);
  expect(mockSign).toHaveBeenCalledTimes(2);
});

it("coalesces a double tap and recovers an uncertain confirmation without resending money", async () => {
  let entered!: () => void;
  const confirming = new Promise<void>((resolve) => { entered = resolve; });
  const wait = Promise.withResolvers<{ value: { err: null } }>();
  mockConnection.confirmTransaction.mockImplementationOnce(() => { entered(); return wait.promise; });
  const original = send();
  await confirming;
  await expect(send()).rejects.toThrow(/in progress/);
  const storage = useBond.getState().storage!;
  expect(await storage.getItem(`bond.payment.${peer.did}.${roomId}.direct`)).toBeTruthy();
  // Recover from a real post-confirmation failure to append the receipt.
  jest.spyOn(storage, "append").mockRejectedValueOnce(new Error("storage unavailable"));
  wait.resolve({ value: { err: null } });
  await expect(original).rejects.toThrow(/storage unavailable/);
  expect(room()).toHaveLength(0);
  await send();
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(room()).toHaveLength(1);
  expect(await storage.getItem(`bond.payment.${peer.did}.${roomId}.direct`)).toBeNull();
});

it("releases an expired submission only after a caught-up history lookup and a new payment tap", async () => {
  // Interrupt the first write after MWA returns. Retry must still have the pending signature.
  jest.spyOn(useBond.getState().storage!, "setItem").mockRejectedValueOnce(new Error("disk busy"));
  await expect(send()).rejects.toThrow("disk busy");
  mockConnection.getSignatureStatus.mockResolvedValueOnce({ context: { slot: 400 }, value: null });
  mockConnection.confirmTransaction.mockResolvedValueOnce({ value: { err: { InstructionError: [0, "Custom"] } } });
  // A lagging reader cannot declare expiry. Confirmation still runs and reports the real failure.
  await expect(send()).rejects.toThrow(/did not confirm on-chain/);
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(room()).toHaveLength(0);

  jest.spyOn(useBond.getState().storage!, "setItem").mockRejectedValueOnce(new Error("disk busy"));
  await expect(send()).rejects.toThrow("disk busy");
  mockConnection.getSignatureStatus.mockResolvedValueOnce({ context: { slot: 501 }, value: null });
  await expect(send()).rejects.toThrow(/expired without landing/);
  expect(mockConnection.getSignatureStatus).toHaveBeenLastCalledWith(signature, { searchTransactionHistory: true });
  expect(mockSign).toHaveBeenCalledTimes(2);
  await send();
  expect(mockSign).toHaveBeenCalledTimes(3);
  expect(room()).toHaveLength(1);
});

it("sends and recovers on the chosen network when the setting changes after submission", async () => {
  const { setTransactionCluster, storage } = useBond.getState();
  await setTransactionCluster("mainnet-beta");
  const transferUsdc = () => useBond.getState().sendPayment(roomId, null, to, "2");
  mockConnection.getParsedTransaction.mockResolvedValue(transfer("2000000", undefined, USDC_MAINNET_MINT));
  jest.spyOn(storage!, "append").mockRejectedValueOnce(new Error("disk busy"));
  await expect(transferUsdc()).rejects.toThrow("disk busy");
  expect(mockBuild).toHaveBeenCalledWith(mockConnection, expect.anything(), expect.anything(), "2", { mint: expect.objectContaining({ value: USDC_MAINNET_MINT }) });
  expect(mockSign).toHaveBeenCalledWith(tx, { authToken: mockWallet.authToken, chain: "solana:mainnet" });

  await setTransactionCluster("devnet");
  await expect(transferUsdc()).rejects.toThrow("Your earlier payment is recorded");
  expect(mockRpc.mock.calls).toEqual([["mainnet-beta"], ["mainnet-beta"]]);
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(mockConnection.getParsedTransaction).toHaveBeenCalledTimes(2);
  expect(room()[0].payload).toMatchObject({ signature, cluster: "mainnet-beta", mint: USDC_MAINNET_MINT, status: "confirmed" });
  expect(verifyNode(room()[0])).toBe("verified");
});

it("stops raw payments to the paying wallet on Mainnet and allows the Devnet demo", async () => {
  const { setTransactionCluster, sendPayment } = useBond.getState();
  await setTransactionCluster("mainnet-beta");
  await expect(sendPayment(roomId, null, from, "2")).rejects.toThrow(/paying wallet/);
  expect(mockBuild).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
  await setTransactionCluster("devnet");
  expect((await sendPayment(roomId, null, from, "2")).payload).toMatchObject({ cluster: "devnet", from, to: from });
  expect(mockSign).toHaveBeenCalledTimes(1);
});

it("requires the network in a signed bill before authorizing a payment", async () => {
  const { setTransactionCluster } = useBond.getState();
  await setTransactionCluster("mainnet-beta");
  seat(0);
  const request = await useBond.getState().postSettle(roomId, null, createBill(fiat, to, people, undefined, "mainnet-beta"));
  expect(verifyNode(request)).toBe("verified");
  expect(mockGate.mock.calls).toEqual([["unlockKey", { reason: "sign this bill request" }]]);
  mockGate.mockClear();
  seat(1);
  const details = { settleId: request.id, fiat: { ...fiat, amount: "250" } };
  const repay = () => useBond.getState().sendPayment(roomId, request.id, to, "2.705042", undefined, details);
  await setTransactionCluster("devnet");
  await expect(repay()).rejects.toThrow("Choose the bill's network");
  expect(mockGate).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
  await setTransactionCluster("mainnet-beta");
  mockConnection.getParsedTransaction.mockResolvedValue(transfer("2705042", billMemo(request, peer.did), USDC_MAINNET_MINT));
  expect((await repay()).payload).toMatchObject({ cluster: "mainnet-beta", mint: USDC_MAINNET_MINT, settleId: request.id });
  expect(mockGate.mock.calls).toEqual([["spend", { amountUsdc: 2.705042 }]]);
  expect(settleProgress(request, room())!.shares[1].paidBase).toBe(2705042n);
});
