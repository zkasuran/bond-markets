import type { Connection } from "@solana/web3.js";
import { PublicKey, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { Platform } from "react-native";
import { generateKeypair, signBytes } from "../../identity/keys";
import { APP_IDENTITY } from "../../constants/app-identity";
import { requireAuth } from "../../protection/gate";
import { bindWalletToIdentity, loadBinding } from "../binding";
import { buildUsdcTransfer } from "../usdc";
import { connectWallet, disconnectWallet, reauthorizeOrAuthorize, signAndSendTransaction } from "../wallet";

// Keep the installed web3.js adapter. Only the far side of its MWA transport is in-process.
const mockWallet = {
  authorize: jest.fn(), deauthorize: jest.fn(), signMessages: jest.fn(), signAndSendTransactions: jest.fn(),
};
let mockTeardownFailure = false;
jest.mock("@solana-mobile/mobile-wallet-adapter-protocol", () => ({
  transact: async (session: (wallet: typeof mockWallet) => unknown) => {
    const result = await session(mockWallet);
    if (mockTeardownFailure) throw new Error("Session closed during teardown");
    return result;
  },
}));
jest.mock("../../protection/gate", () => ({ requireAuth: jest.fn() }));
jest.mock("expo-secure-store", () => {
  const data = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => data.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { data.set(key, value); },
  };
});

const originalOS = Platform.OS;
const walletKey = generateKeypair();
const payer = new PublicKey(walletKey.publicKey);
const addressBase64 = Buffer.from(walletKey.publicKey).toString("base64");
const session = { accounts: [{ address: addressBase64 }], auth_token: "first", wallet_uri_base: "https://wallet.example" };

beforeEach(() => {
  jest.resetAllMocks();
  mockTeardownFailure = false;
  (Platform as { OS: string }).OS = "android";
  mockWallet.authorize.mockResolvedValue(session);
  jest.mocked(requireAuth).mockResolvedValue({ ok: true, trigger: "unlockKey", method: "pin", outcome: "granted" });
});
afterEach(() => { (Platform as { OS: string }).OS = originalOS; });

it("leaves the wallet closed and the device unbound after signing is cancelled", async () => {
  jest.mocked(requireAuth).mockResolvedValue({ ok: false, trigger: "unlockKey", method: "pin", outcome: "cancelled" });
  const device = generateKeypair();
  await expect(bindWalletToIdentity(device.did, device.secretKey)).rejects.toThrow("Signing was not approved");
  expect(mockWallet.authorize).not.toHaveBeenCalled();
  expect(mockWallet.signMessages).not.toHaveBeenCalled();
  expect(await loadBinding(device.did)).toBeNull();
});

it("connects on devnet and binds a device signature to the wallet that signed over MWA", async () => {
  const connected = await connectWallet();
  expect(mockWallet.authorize).toHaveBeenCalledWith({ chain: "solana:devnet", identity: APP_IDENTITY });
  expect(connected.address).toBe(payer.toBase58());

  mockWallet.authorize.mockResolvedValueOnce({ ...session, auth_token: "rotated" });
  mockWallet.signMessages.mockImplementation(async ({ addresses, payloads }) => {
    expect(addresses).toEqual([addressBase64]);
    const message = Buffer.from(payloads[0], "base64");
    const signature = signBytes(Uint8Array.from(message), walletKey.secretKey);
    return { signed_payloads: [Buffer.concat([message, signature]).toString("base64")] };
  });
  const device = generateKeypair();
  const { connection, binding } = await bindWalletToIdentity(device.did, device.secretKey, connected);
  expect(connection.authToken).toBe("rotated");
  expect(binding.walletAddress).toBe(payer.toBase58());
  expect(await loadBinding(device.did)).toEqual(binding);
  await disconnectWallet(connection.authToken);
  expect(mockWallet.deauthorize).toHaveBeenCalledWith({ auth_token: "rotated" });
});

it.each([["legacy", false], ["v0", false], ["v0", true]] as const)(
  "returns a signature for a %s devnet USDC transfer (teardown failed: %s)", async (version, teardownFailure) => {
  mockTeardownFailure = teardownFailure;
  const blockhash = new PublicKey(generateKeypair().publicKey).toBase58();
  const recipient = new PublicKey(generateKeypair().publicKey);
  const rpc = { getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }) };
  const transfer = await buildUsdcTransfer(rpc as Connection, payer, recipient, "0.01");
  const tx = version === "legacy" ? transfer.transaction : new VersionedTransaction(new TransactionMessage({
    payerKey: payer, recentBlockhash: blockhash, instructions: transfer.transaction.instructions,
  }).compileToV0Message());
  const message = tx instanceof Transaction ? tx.serializeMessage() : tx.message.serialize();
  const signature = signBytes(Uint8Array.from(message), walletKey.secretKey);

  mockWallet.signAndSendTransactions.mockImplementation(async ({ payloads, options }) => {
    expect(options.min_context_slot).toBe(15);
    const unsigned = Buffer.from(payloads[0], "base64");
    const received = VersionedTransaction.deserialize(unsigned);
    expect(received.message.staticAccountKeys[0].equals(payer)).toBe(true);
    expect(Buffer.from(received.message.serialize())).toEqual(Buffer.from(message));
    return { signatures: [Buffer.from(signature).toString("base64")] };
  });
  await expect(signAndSendTransaction(tx, { authToken: "first", minContextSlot: 15 })).resolves.toBe(base58.encode(signature));
  expect(mockWallet.signAndSendTransactions).toHaveBeenCalledTimes(1);
  expect(mockWallet.authorize).toHaveBeenCalledWith({ chain: "solana:devnet", identity: APP_IDENTITY, auth_token: "first" });
  },
);

it("uses the public key of a Wallet Standard account and rejects a mismatched address", async () => {
  const account = { publicKey: walletKey.publicKey, address: payer.toBase58(), chains: ["solana:devnet"], features: [] };
  mockWallet.authorize.mockResolvedValue({ ...session, accounts: [account] });
  expect(await reauthorizeOrAuthorize(mockWallet, "first")).toMatchObject({ address: account.address, addressBase64 });
  mockWallet.authorize.mockResolvedValue({ ...session, accounts: [{ ...account, address: "mismatch" }] });
  await expect(reauthorizeOrAuthorize(mockWallet, "first")).rejects.toThrow(/does not match/);
});

it("requires the requested chain when an account advertises its supported networks", async () => {
  const account = { address: addressBase64, chains: ["solana:mainnet"] };
  mockWallet.authorize.mockResolvedValue({ ...session, accounts: [account] });
  await expect(connectWallet()).rejects.toThrow("requested network");
  await expect(reauthorizeOrAuthorize(mockWallet, "first", payer.toBase58(), "solana:mainnet"))
    .resolves.toMatchObject({ address: payer.toBase58() });
});
