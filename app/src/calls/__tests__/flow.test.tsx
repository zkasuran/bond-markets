import { base58 } from "@scure/base";
import { VersionedTransaction } from "@solana/web3.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { Linking, Platform, Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { ulid } from "ulidx";
import YouScreen from "@/app/(tabs)/you";
import RoomScreen from "@/app/room/[roomId]/index";
import SettingsScreen from "@/app/settings";
import TokenScreen from "@/app/token/[address]";
import { setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { Button } from "@/components/ui/Button";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import { formatMarketTime, formatPriceUsd } from "@/market/format";
import { isType } from "@/model/messages";
import type { CallAnchor } from "@/model/call";
import { requireAuth } from "@/protection/gate";
import { getConnection } from "@/solana/config";
import { useWallet } from "@/solana/store";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import prices from "../../../../server/test/contracts/market-prices.json";
import token from "../../../../server/test/contracts/market-token.json";
import verified from "../../../../server/test/contracts/calls-verify.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";
import { CallReceipt } from "../CallReceipt";
import { CallAction } from "../CallSheet";
import { callHash, callMemo } from "../payload";

const mockWallet = { authorize: jest.fn(), signAndSendTransactions: jest.fn() };
const mockRouter = { dismissTo: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => true };
let mockOffline = false;
let mockAssociationError: unknown;
let mockParams: { roomId?: string; address?: string };
jest.mock("@solana-mobile/mobile-wallet-adapter-protocol", () => ({
  transact: (session: (wallet: typeof mockWallet) => unknown) => mockAssociationError ? Promise.reject(mockAssociationError) : session(mockWallet),
}));
jest.mock("@/utils/network-state", () => ({ isOffline: () => mockOffline }));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams, useIsFocused: () => true, useRouter: () => mockRouter,
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn() }));
jest.mock("@/solana/config", () => ({ ...jest.requireActual("@/solana/config"), getConnection: jest.fn() }));

jest.setTimeout(25_000);

const mint = token.token.address;
const walletKey = generateKeypair();
const walletAddress = publicKeyToSolanaAddress(walletKey.publicKey);
const addressBase64 = Buffer.from(walletKey.publicKey).toString("base64");
const blockhash = publicKeyToSolanaAddress(generateKeypair().publicKey);
const crew = ulid();
const otherRoom = ulid();
const originalPlatform = Platform.OS;
const authGranted = { ok: true, trigger: "unlockKey", method: "pin", outcome: "granted" } as const;
const mockVerify = jest.fn<Promise<Response>, [CallAnchor]>();
let tree: ReactTestRenderer | undefined;
let queries: QueryClient;
let storage: MemoryStorage;
let walletTransaction: VersionedTransaction | undefined;
let asOf: string;

beforeEach(() => {
  jest.clearAllMocks();
  mockWallet.authorize.mockReset();
  mockWallet.signAndSendTransactions.mockReset();
  mockVerify.mockReset();
  mockOffline = false;
  mockAssociationError = undefined;
  jest.mocked(requireAuth).mockReset();
  (Platform as { OS: string }).OS = "android";
  asOf = new Date().toISOString();
  storage = new MemoryStorage();
  queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  mockParams = { roomId: crew };
  walletTransaction = undefined;
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, storage, identity: { did, kind: "human", displayName: "Mira" }, secretKey,
    rooms: [{ id: crew, title: "Crew", createdAt: asOf }, { id: otherRoom, title: "Research", createdAt: asOf }],
    openRoomSync: async () => false, closeRoomSync: () => {},
  });
  useWallet.setState({ available: true, connectedAddress: walletAddress, addressBase64, authToken: "fake-wallet-session" });
  jest.mocked(requireAuth).mockResolvedValue(authGranted);
  jest.mocked(getConnection).mockReturnValue({ getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }) } as ReturnType<typeof getConnection>);
  mockWallet.authorize.mockResolvedValue({ accounts: [{ address: addressBase64 }], auth_token: "fake-wallet-session" });
  mockWallet.signAndSendTransactions.mockImplementation(async ({ payloads }) => {
    walletTransaction = VersionedTransaction.deserialize(Buffer.from(payloads[0], "base64"));
    const sig = signBytes(walletTransaction.message.serialize(), walletKey.secretKey);
    return { signatures: [Buffer.from(sig).toString("base64")] };
  });
  setFetchImpl(async (url, init) => {
    if (url.endsWith("/session/challenge")) return Response.json({ challenge: "flow-test" });
    if (url.endsWith("/session")) return Response.json({ token: "flow-session", expiresAt: Date.now() + 3_600_000 });
    if (url.endsWith(`/market/token/${mint}`)) return Response.json({ ...token, asOf });
    if (url.endsWith(`/market/prices?addresses=${mint}`)) {
      return Response.json({ ...prices, asOf, prices: [{ ...prices.prices[0], address: mint, priceUsd: "0.189900" }] });
    }
    expect(url).toMatch(/\/v1\/calls\/verify$/);
    expect(init?.headers?.authorization).toBe("Bearer flow-session");
    return mockVerify(JSON.parse(init?.body ?? "{}"));
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  queries.clear();
  invalidateSession();
  setFetchImpl(null);
  useBond.setState(useBond.getInitialState(), true);
  useWallet.setState(useWallet.getInitialState(), true);
  (Platform as { OS: string }).OS = originalPlatform;
  jest.restoreAllMocks();
});

async function show(element: ReactElement) {
  await act(async () => {
    const view = <QueryClientProvider client={queries}>{element}</QueryClientProvider>;
    if (tree) tree.update(view);
    else tree = create(view);
  });
}

function text(value: string) {
  return tree!.root.findAllByType(Text).some((item) => item.props.children === value);
}

async function settle(check: () => boolean) {
  const deadline = Date.now() + 12_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("The call flow did not reach the expected state");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}

function button(id: string) {
  return tree!.root.findAllByType(Button).find((item) => item.props.testID === id);
}

async function press(id: string) {
  const target = button(id);
  expect(target).toBeDefined();
  await act(async () => target!.props.onPress());
}

async function choose(label: string) {
  const choice = tree!.root.findAllByProps({ accessibilityLabel: label }).find((item) => typeof item.props.onPress === "function");
  expect(choice?.props.accessibilityRole).toBe("radio");
  await act(async () => choice!.props.onPress());
}

it("renews wallet authorization and signs the selected call once before checking its entry", async () => {
  const auth = Promise.withResolvers<typeof authGranted>();
  const api = Promise.withResolvers<Response>();
  mockVerify.mockReturnValueOnce(api.promise);
  mockWallet.authorize.mockRejectedValueOnce({ code: -1 });
  mockWallet.authorize.mockResolvedValueOnce({ accounts: [{ address: addressBase64 }], auth_token: "refreshed-wallet-session" });
  const parent = await useBond.getState().postText(crew, null, "$JUP", [], { tokenCard: {
    address: mint, symbol: "JUP", snapshotAt: asOf, snapshotPriceUsd: "0.188000",
  } });
  jest.mocked(requireAuth).mockClear().mockReturnValueOnce(auth.promise);
  await show(<RoomScreen />);
  await press("open-call-sheet");
  await choose("Down");
  await choose("7d");
  await act(async () => tree!.root.findAllByType(TextInput).find((n) => n.props.testID === "call-note")!.props.onChangeText(" Watch liquidity "));
  await settle(() => button("submit-call")?.props.disabled === false);
  expect(text(`As of ${formatMarketTime(asOf)}`)).toBe(true);
  expectSingleMarketCredit(tree!.root.findByType(CallAction));
  const submit = button("submit-call")!.props.onPress;
  await act(async () => { submit(); submit(); });
  expect(requireAuth).toHaveBeenCalledTimes(1);
  expect(requireAuth).toHaveBeenCalledWith("unlockKey", { reason: "sign this call" });
  expect(getConnection).not.toHaveBeenCalled();
  expect(mockWallet.authorize).not.toHaveBeenCalled();
  expect(await storage.nodesForRoom(crew)).toHaveLength(1);

  await act(async () => auth.resolve(authGranted));
  await settle(() => mockVerify.mock.calls.length === 1 && text("Call pending"));
  const [anchor] = mockVerify.mock.calls[0];
  const [original, node] = await storage.nodesForRoom(crew);
  expect(original.id).toBe(parent.id);
  if (!isType(node, "call")) throw new Error("Expected the signed call node");
  expect(verifyNode(node)).toBe("verified");
  expect(node.parentId).toBe(parent.id);
  expect(node.payload).toMatchObject({ ...anchor, note: "Watch liquidity", symbol: "JUP" });
  expect(anchor.call).toMatchObject({ room: crew, caller: walletAddress, token: mint, did: node.author.did,
    direction: "down", horizon: "7d", entryPriceUsd: "0.189900", entryAt: asOf, nonce: expect.stringMatching(/^[0-9a-f]{16}$/) });
  expect(anchor.cluster).toBe("devnet");
  expect(getConnection).toHaveBeenCalledWith("devnet");
  expect(mockWallet.authorize).toHaveBeenNthCalledWith(1, expect.objectContaining({ chain: "solana:devnet", auth_token: "fake-wallet-session" }));
  expect(mockWallet.authorize.mock.calls[1][0]).not.toHaveProperty("auth_token");
  expect(useWallet.getState().authToken).toBe("refreshed-wallet-session");
  expect(mockWallet.signAndSendTransactions).toHaveBeenCalledTimes(1);
  expect(walletTransaction?.message.staticAccountKeys[0].toBase58()).toBe(walletAddress);
  const [ix] = walletTransaction!.message.compiledInstructions;
  expect(Buffer.from(ix.data).toString("utf8")).toBe(callMemo(anchor.call));
  expect(anchor.signature).toBe(base58.encode(signBytes(walletTransaction!.message.serialize(), walletKey.secretKey)));

  const candleStart = Math.floor(Date.parse(asOf) / 60_000) * 60 - 60;
  const blockTime = candleStart + 17;
  const candleAt = new Date(candleStart * 1_000).toISOString();
  await act(async () => api.resolve(Response.json({ ...verified, ...anchor, blockTime, hash: callHash(anchor.call),
    entry: { ...verified.entry, at: candleAt },
  })));
  await settle(() => text("Call verified"));
  expect(text(`Entry price ${formatPriceUsd(verified.entry.priceUsd)}`)).toBe(true);
  expect(text(`1m candle at ${formatMarketTime(candleAt)}`)).toBe(true);
  expect(text(`Solana block time ${formatMarketTime(new Date(blockTime * 1_000).toISOString())}`)).toBe(true);
  expectSingleMarketCredit(tree!.root.findByType(CallReceipt));
  expect(text("Watch liquidity")).toBe(true);
  expect(await storage.nodesForRoom(crew)).toEqual([original, node]);
  const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  const explorer = tree!.root.findAllByProps({ accessibilityLabel: "View call on Solana Explorer (Devnet)" })[0];
  await act(async () => explorer.props.onPress());
  expect(openURL).toHaveBeenCalledWith(`https://explorer.solana.com/tx/${anchor.signature}?cluster=devnet`);
});

it("keeps the token screen draft after denied protection, wallet cancellation and send failure", async () => {
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, trigger: "unlockKey", method: "pin", outcome: "no_pin" });
  mockWallet.signAndSendTransactions.mockRejectedValueOnce({ code: -3 }).mockRejectedValueOnce({ code: "ERROR_SESSION_CLOSED" });
  mockParams = { address: mint };
  await show(<TokenScreen />);
  await press("open-call-sheet");
  await choose("Research");
  await settle(() => button("submit-call")?.props.disabled === false);

  await press("submit-call");
  await settle(() => text("Set a PIN in Protection to sign calls."));
  expect(mockWallet.authorize).not.toHaveBeenCalled();
  expect(getConnection).not.toHaveBeenCalled();

  await press("submit-call");
  await settle(() => text("Signing cancelled. No call was posted."));
  await press("submit-call");
  await settle(() => text("Could not confirm the wallet sent this call. Check wallet activity before trying again."));
  expect(mockWallet.signAndSendTransactions).toHaveBeenCalledTimes(2);
  expect(mockVerify).not.toHaveBeenCalled();
  expect(await storage.nodesForRoom(crew)).toEqual([]);
  expect(await storage.nodesForRoom(otherRoom)).toEqual([]);
  expect(mockRouter.dismissTo).not.toHaveBeenCalled();
});

it("keeps the draft and skips signing when the phone is offline, RPC is down or no wallet is installed", async () => {
  mockParams = { address: mint };
  const rpc = jest.fn().mockRejectedValue(new Error("RPC unreachable"));
  jest.mocked(getConnection).mockReturnValueOnce({ getLatestBlockhash: rpc } as unknown as ReturnType<typeof getConnection>);
  await show(<TokenScreen />);
  await press("open-call-sheet");
  await choose("Research");
  await settle(() => button("submit-call")?.props.disabled === false);

  mockOffline = true;
  await press("submit-call");
  await settle(() => text("You're offline. Turn off airplane mode or connect to Wi-Fi then try again."));
  expect(requireAuth).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();

  mockOffline = false;
  await press("submit-call");
  await settle(() => text("Could not reach Solana. Check your connection and turn off airplane mode if it's on. Then try again."));
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(mockWallet.authorize).not.toHaveBeenCalled();

  mockAssociationError = { code: "ERROR_WALLET_NOT_FOUND" };
  await press("submit-call");
  await settle(() => text("No Solana wallet found. Install a Mobile Wallet Adapter wallet then connect it in Bond."));
  expect(mockWallet.authorize).not.toHaveBeenCalled();
  expect(mockWallet.signAndSendTransactions).not.toHaveBeenCalled();
  expect(mockVerify).not.toHaveBeenCalled();
  expect(await storage.nodesForRoom(otherRoom)).toEqual([]);
});

it("uses the saved mainnet setting and retries a room write without a second wallet prompt", async () => {
  mockVerify.mockResolvedValueOnce(Response.json({ error: "wrong_memo" }, { status: 422 }));
  mockParams = { address: mint };
  const openRoomSync = jest.fn(async () => true);
  const closeRoomSync = jest.fn();
  useBond.setState({ openRoomSync, closeRoomSync });
  await show(<YouScreen />);
  await act(async () => tree!.root.findAllByType(Button).find((item) => item.props.title === "Settings")!.props.onPress());
  expect(mockRouter.push).toHaveBeenCalledWith("/settings");
  await show(<SettingsScreen />);
  await choose("Mainnet");
  expect(useBond.getState().transactionCluster).toBe("devnet");
  expect(await storage.getItem("bond.transactionCluster")).toBeNull();
  await act(async () => tree!.root.findAllByType(Button).find((item) => item.props.title === "Keep Devnet")!.props.onPress());
  expect(useBond.getState().callCluster).toBe("devnet");
  await choose("Mainnet");
  await act(async () => tree!.root.findAllByType(Button).find((item) => item.props.title === "Use Mainnet")!.props.onPress());
  await settle(() => useBond.getState().callCluster === "mainnet-beta");
  expect(await storage.getItem("bond.transactionCluster")).toBe("mainnet-beta");
  jest.spyOn(storage, "append").mockRejectedValueOnce(new Error("disk busy"));
  await show(<TokenScreen />);
  await press("open-call-sheet");
  await choose("Research");
  await settle(() => button("submit-call")?.props.disabled === false);
  await press("submit-call");
  await settle(() => button("submit-call")?.props.title === "Save call receipt");
  expect(await storage.nodesForRoom(otherRoom)).toEqual([]);
  expect(mockVerify).not.toHaveBeenCalled();
  expect(closeRoomSync).toHaveBeenCalledWith(otherRoom);
  expect(getConnection).toHaveBeenCalledWith("mainnet-beta");
  expect(mockWallet.authorize).toHaveBeenCalledWith(expect.objectContaining({ chain: "solana:mainnet" }));

  await press("submit-call");
  await settle(() => mockRouter.dismissTo.mock.calls.length === 1 && mockVerify.mock.calls.length === 1);
  expect(mockWallet.signAndSendTransactions).toHaveBeenCalledTimes(1);
  expect(openRoomSync.mock.calls).toEqual([[otherRoom], [otherRoom]]);
  expect(mockVerify.mock.calls[0][0]).toMatchObject({ cluster: "mainnet-beta", call: { room: otherRoom } });
  expect(mockRouter.dismissTo).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: otherRoom } });
  const [node] = await storage.nodesForRoom(otherRoom);
  expect(verifyNode(node)).toBe("verified");
  expect(await storage.nodesForRoom(crew)).toEqual([]);
  mockParams = { roomId: otherRoom };
  await show(<RoomScreen />);
  await settle(() => text("Call rejected"));
  expect(text("The memo does not match this call.")).toBe(true);
  expect(text("Call verified")).toBe(false);
  expect(await storage.nodesForRoom(otherRoom)).toEqual([node]);
});
