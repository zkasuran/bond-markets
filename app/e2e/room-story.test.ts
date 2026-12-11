import { base58 } from "@scure/base";
import { decodeTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, type Connection, type Transaction } from "@solana/web3.js";
import { EventEmitter, once } from "node:events";
import { Platform } from "react-native";
import WebSocket from "ws";
import { createAlertClient } from "@/alerts/client";
import { setFetchImpl } from "@/bridge/net";
import { invalidateSession, requestSessionToken } from "@/bridge/session";
import { verifyCall } from "@/calls/client";
import { loadRoomCalls } from "@/calls/history";
import { signCall } from "@/calls/sign-call";
import { generateKeypair, signBytes } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import { loadOrCreateIdentity } from "@/identity/storage";
import { createMarketClient } from "@/market/client";
import { isType } from "@/model/messages";
import type { BondNode } from "@/model/node";
import { isVerifiedPnlCard } from "@/model/pnl-card";
import { safetyCardSnapshot } from "@/model/safety-card";
import { tokenCardSnapshot } from "@/model/token-card";
import { quotedUsdc } from "@/settle/fiat";
import { getConnection } from "@/solana/config";
import { useWallet } from "@/solana/store";
import { USDC_DEVNET_MINT } from "@/solana/usdc-amount";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import { createSyncClient } from "@/sync/client";
import alertContract from "../../server/test/contracts/alerts-inbox.json";
import fiatContract from "../../server/test/contracts/market-fiat.json";
import pnlContract from "../../server/test/contracts/market-wallet-pnl.json";
import safetyContract from "../../server/test/contracts/market-safety-jup.json";
import tokenContract from "../../server/test/contracts/market-token.json";
import { withRoomServer } from "./room-server";

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => {
  const items = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => items.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { items.set(key, value); },
    deleteItemAsync: async (key: string) => { items.delete(key); },
  };
});
jest.mock("@/protection/gate", () => ({ requireAuth: async () => ({ ok: true }) }));
jest.mock("@/solana/config", () => ({ ...jest.requireActual("@/solana/config"), getConnection: jest.fn() }));
const mockWallet = { authorize: jest.fn(), signMessages: jest.fn(), signAndSendTransactions: jest.fn() };
jest.mock("@solana-mobile/mobile-wallet-adapter-protocol-web3js", () => ({
  transact: (session: (wallet: typeof mockWallet) => unknown) => session(mockWallet),
}));

const started = "2026-12-11T12:06:50.000Z";
const previousGateway = process.env.EXPO_PUBLIC_BOND_GATEWAY;
const previousPlatform = Platform.OS;
const previousSocket = globalThis.WebSocket;

async function replayOnAnotherDevice(gateway: string, room: string, expected: BondNode[]) {
  const peer = generateKeypair();
  const token = await requestSessionToken(gateway, peer);
  expect(typeof token).toBe("string");
  const storage = new MemoryStorage();
  const pending = new Set(expected.map((node) => node.id));
  const received = new EventEmitter();
  const sync = createSyncClient({ gatewayBaseUrl: gateway, roomId: room, token, sinceLamport: async () => 0,
    onRemoteNode: async (node) => {
      await storage.append(node);
      if (pending.delete(node.id) && pending.size === 0) received.emit("complete");
    },
  });
  const complete = once(received, "complete", { signal: AbortSignal.timeout(30_000) });
  sync.start();
  try {
    await complete;
    return await storage.nodesForRoom(room);
  } finally { sync.stop(); }
}

function installWallet(payer: Keypair, land: (wire: string) => Promise<string>) {
  const address = payer.publicKey.toBase58();
  const account = Buffer.from(payer.publicKey.toBytes()).toString("base64");
  const signed = new Map<string, Transaction>();
  mockWallet.authorize.mockResolvedValue({ accounts: [{ address: account }], auth_token: "room-wallet-session" });
  mockWallet.signMessages.mockImplementation(async ({ payloads: [message] }) => [signBytes(message, payer.secretKey.subarray(0, 32))]);
  mockWallet.signAndSendTransactions.mockImplementation(async ({ transactions: [tx] }: { transactions: Transaction[] }) => {
    tx.sign(payer);
    const signature = await land(tx.serialize().toString("base64"));
    expect(signature).toBe(base58.encode(tx.signature!));
    signed.set(signature, tx);
    return [signature];
  });
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }),
    confirmTransaction: async ({ signature }: { signature: string }) => ({ value: { err: signed.has(signature) ? null : "unknown signature" } }),
    // Derive simulated post-transfer balances from the transaction the wallet actually
    // signed. The phone independently matches both deltas against its pending receipt.
    getParsedTransaction: jest.fn(async (signature: string) => {
      const tx = signed.get(signature);
      if (!tx) return null;
      const [createAccount, transfer] = tx.instructions;
      const { data, keys } = decodeTransferCheckedInstruction(transfer);
      const recipient = createAccount.keys[2].pubkey;
      expect(keys.source.pubkey.equals(getAssociatedTokenAddressSync(keys.mint.pubkey, payer.publicKey))).toBe(true);
      expect(keys.destination.pubkey.equals(getAssociatedTokenAddressSync(keys.mint.pubkey, recipient))).toBe(true);
      expect(keys.owner.pubkey.toBase58()).toBe(address);
      expect(data.decimals).toBe(6);
      const balance = { mint: keys.mint.pubkey.toBase58(), uiTokenAmount: { amount: data.amount.toString() } };
      return { meta: { err: null, preTokenBalances: [{ ...balance, owner: address }],
        postTokenBalances: [{ ...balance, owner: recipient.toBase58() }] } };
    }),
  };
  jest.mocked(getConnection).mockReturnValue(connection as unknown as Connection);
  return connection;
}

afterEach(() => {
  for (const { id } of useBond.getState().rooms) useBond.getState().closeRoomSync(id);
  setFetchImpl(null);
  invalidateSession();
  useBond.setState(useBond.getInitialState(), true);
  useWallet.setState(useWallet.getInitialState(), true);
  if (previousGateway === undefined) delete process.env.EXPO_PUBLIC_BOND_GATEWAY;
  else process.env.EXPO_PUBLIC_BOND_GATEWAY = previousGateway;
  (Platform as { OS: string }).OS = previousPlatform;
  globalThis.WebSocket = previousSocket;
  jest.useRealTimers();
});

it("carries one trader's market receipts through a room from the first quote to settlement", async () => {
  const payer = Keypair.generate();
  const wallet = payer.publicKey.toBase58();
  await withRoomServer(wallet, async ({ gateway, send, land, sample }) => {
    jest.useFakeTimers({ now: Date.parse(started), doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
      "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
    (Platform as { OS: string }).OS = "android";
    (globalThis as { WebSocket: unknown }).WebSocket = class extends WebSocket {
      constructor(url: string, protocols: string[]) {
        super(url, protocols, { origin: new URL(gateway).origin });
      }
    };
    process.env.EXPO_PUBLIC_BOND_GATEWAY = gateway;
    setFetchImpl(send);
    const rpc = installWallet(payer, land);
    const { identity, secretKey } = await loadOrCreateIdentity("Mira");
    const signer = { did: identity.did, secretKey };
    const { address: mint, priceUsd, symbol } = tokenContract.token;
    expect((await send(`${gateway}/market/token/${mint}`)).status).toBe(401);
    const session = await requestSessionToken(gateway, signer);
    expect(typeof session).toBe("string");
    const storage = new MemoryStorage();
    useBond.setState({ identity, secretKey, storage });
    const bond = useBond.getState();
    const { id: room } = await bond.createRoom("Trading crew");
    expect(await bond.openRoomSync(room)).toBe(true);
    useWallet.setState({ available: true });
    expect(await useWallet.getState().connect()).toMatchObject({ address: wallet });
    expect(await useWallet.getState().bindIdentity(identity.did)).toMatchObject({ walletAddress: wallet, did: identity.did });

    const market = createMarketClient({ signer });
    const quote = await market.token(mint);
    const snapshot = tokenCardSnapshot(quote);
    expect(snapshot).toEqual({ address: mint, symbol, snapshotPriceUsd: priceUsd, snapshotAt: started });
    const card = await bond.postText(room, null, "$JUP", [], { tokenCard: snapshot! });
    expect(card).toMatchObject({ type: "token_card", payload: { ...snapshot, body: "$JUP" } });
    const safety = await market.safety(mint);
    const safetyCard = await bond.postSafetyCard(room, safetyCardSnapshot(safety)!);
    expect(safetyCard).toMatchObject({ type: "safety_card", payload: { address: mint, symbol, snapshotAt: started,
      verdict: safetyContract.verdict, reasons: safetyContract.reasons.map(({ code, level, text }) => ({ code, level, text })) } });

    const prices = await market.prices([mint]);
    const expectedAlert = alertContract.entries[0].node.payload;
    const anchor = await signCall({ room, token: mint, direction: "up", horizon: "24h", symbol,
      entryPriceUsd: prices.prices[0].priceUsd, entryAt: prices.asOf }, identity.did, bond.callCluster);
    expect(anchor).toMatchObject({ cluster: "devnet", call: { room, caller: wallet, did: signer.did, token: mint,
      direction: "up", horizon: "24h", entryPriceUsd: expectedAlert.priceUsd, entryAt: started } });
    const call = await bond.postCall(anchor!, card.id);
    expect(call.parentId).toBe(card.id);
    const wrongDirection = { ...call.payload, call: { ...call.payload.call, direction: "down" as const } };
    expect(await verifyCall(wrongDirection, signer)).toEqual({ status: "rejected", message: "The memo does not match this call." });
    const verification = await verifyCall(call.payload, signer);
    expect(verification).toEqual({ status: "verified", blockTime: 1796990837, entry: {
      priceUsd: "0.19165809023613808", at: "2026-12-11T12:07:00.000Z", tf: "1m", poolAddress: tokenContract.token.topPool.address,
    } });
    const board = await loadRoomCalls(room, signer);
    expect(board).toMatchObject([{ rank: 1, caller: wallet, wallet, did: signer.did, sgtMint: null,
      calls: 1, resolved: 0, wins: 0, hitRatePct: null, averageReturnPct: null, bestReturnPct: null,
      history: [{ call: anchor!.call, signature: anchor!.signature, cluster: "devnet", status: "open", exit: null,
        resolvesAt: "2026-12-12T12:07:17.000Z", currentPriceUsd: expectedAlert.priceUsd, returnPct: "-0.07462007" }] }]);

    const client = createAlertClient(signer);
    const rule = await client.create({ room, token: mint, kind: "price_above", threshold: expectedAlert.threshold, windowMinutes: null });
    expect(rule.createdAt).toBe("2026-12-11T12:29:00.000Z");
    expect(await client.list(room)).toEqual([rule]);
    await sample("low");
    expect(await client.inbox(0)).toEqual({ entries: [], nextSince: 0 });
    const firedAt = await sample("high");
    jest.setSystemTime(Date.parse(firedAt));
    const inbox = await client.inbox(0);
    expect(inbox.entries).toHaveLength(1);
    const alert = inbox.entries[0].node;
    expect(alert).toMatchObject({ roomId: room, type: "alert", author: { kind: "agent", displayName: "Bond Alerts" },
      payload: { ...expectedAlert, ruleId: rule.id } });
    expect(verifyNode(alert)).toBe("verified");
    expect(await client.inbox(inbox.nextSince)).toEqual({ entries: [], nextSince: inbox.nextSince });

    const pnl = await bond.sharePnl(room, card.id);
    expect(isVerifiedPnlCard(pnl, verifyNode(pnl))).toBe(true);
    expect(pnl).toMatchObject({ type: "pnl_card", parentId: card.id, payload: { binding: { walletAddress: wallet, did: signer.did },
      snapshot: { ...pnlContract, address: wallet, asOf: firedAt, fetchedAt: firedAt } } });

    const { stale, ...rate } = await market.fiat("INR");
    expect(stale).toBe(false);
    expect(rate).toEqual({ currency: "INR", rate: fiatContract.rates.inr.usdc, asOf: fiatContract.asOf });
    const fiat = { ...rate, amount: "500" };
    const recipient = Keypair.generate().publicKey.toBase58();
    const payment = await bond.sendPayment(room, pnl.id, recipient, quotedUsdc(fiat), "Lunch", { fiat });
    if (!isType(payment, "payment")) throw new Error("Expected the payment receipt.");
    expect(payment).toMatchObject({ type: "payment", parentId: pnl.id, payload: { from: wallet, to: recipient, fiat,
      amount: "5410084", asset: "USDC", mint: USDC_DEVNET_MINT, cluster: "devnet", decimals: 6, status: "confirmed" } });
    expect(payment.payload.signature).not.toBe(call.payload.signature);
    expect(mockWallet.signAndSendTransactions).toHaveBeenCalledTimes(2);
    expect(rpc.getParsedTransaction).toHaveBeenCalledWith(payment.payload.signature, expect.objectContaining({ commitment: "confirmed" }));

    const receipts = await storage.nodesForRoom(room);
    const humanReceipts = [card, safetyCard, call, pnl, payment];
    expect(receipts.filter((n) => n.author.kind === "human")).toEqual(humanReceipts);
    for (const node of humanReceipts) {
      expect(node.author).toMatchObject({ did: signer.did, kind: "human" });
      expect(verifyNode(node)).toBe("verified");
    }
    const expected = [...humanReceipts, alert];
    const replayed = await replayOnAnotherDevice(gateway, room, expected);
    expect(replayed).toHaveLength(expected.length);
    expect(replayed).toEqual(expect.arrayContaining(expected));
  });
}, 120_000);
