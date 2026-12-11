import type { ReactNode } from "react";
import { TextInput } from "react-native";
import { act, create, type ReactTestRenderer, type ReactTestRendererJSON } from "react-test-renderer";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { base64urlnopad } from "@scure/base";
import * as SecureStore from "expo-secure-store";
import contract from "../../../../server/test/contracts/market-wallet-pnl.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";
import RoomScreen from "@/app/room/[roomId]";
import WalletLookupScreen from "@/app/pnl";
import ScannedWalletScreen from "@/app/pnl/[address]";
import { bondGatewayBaseUrl, setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { MessageNode } from "@/components/thread/MessageNode";
import { Button } from "@/components/ui/Button";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import { requireAuth } from "@/protection/gate";
import { isType } from "@/model/messages";
import type { Identity } from "@/model/node";
import { BINDING_CONTEXT, bindingMessageBytes, saveBinding, type BindingChallenge } from "@/solana/binding";
import { createSignedNode } from "@/state/engine";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import { readMarketWalletPnl } from "../contracts";
import { comparePnl } from "../pnl/compare";
import { PnlReceipt } from "../pnl/PnlReceipt";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));
jest.mock("@/components/ui/Screen", () => ({ Screen: require("react-native").View }));
jest.mock("expo-router", () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
}));

const roomId = "01J5MBPCMZSGS1KNFF7H4RW2CY";
const room = { id: roomId, title: "Crew", createdAt: contract.asOf };
const gateway = bondGatewayBaseUrl();
const mockRouter = { push: jest.fn(), back: jest.fn(), canGoBack: () => true };
let mockParams: { roomId?: string; address?: string | string[] };
const slots = new Map<string, string>();
const initialState = useBond.getState();
let tree: ReactTestRenderer;
let queryClient: QueryClient;

function bindingFor(device: ReturnType<typeof generateKeypair>, version = 1) {
  const wallet = generateKeypair();
  const now = Date.now();
  const challenge: BindingChallenge = {
    did: device.did,
    walletAddress: publicKeyToSolanaAddress(wallet.publicKey),
    context: BINDING_CONTEXT,
    nonce: "test-binding",
    version,
    issuedAt: new Date(now - 10_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  const bytes = bindingMessageBytes(challenge);
  return {
    ...challenge,
    boundAt: challenge.issuedAt,
    walletSignature: base64urlnopad.encode(signBytes(bytes, wallet.secretKey)),
    didSignature: base64urlnopad.encode(signBytes(bytes, device.secretKey)),
  };
}

function installIdentity() {
  const device = generateKeypair();
  const identity: Identity = { did: device.did, kind: "human", displayName: "Trader" };
  const storage = new MemoryStorage();
  useBond.setState({
    ready: true, identity, secretKey: device.secretKey, storage, rooms: [room], nodes: {},
    members: { [roomId]: [{ ...identity, role: "owner", joinedAt: room.createdAt }] },
    openRoomSync: jest.fn(async () => false), closeRoomSync: jest.fn(),
  });
  return { device, identity, storage };
}

function fakeWallet(address: string, respond: () => Response | Promise<Response>) {
  const requests = jest.fn(respond);
  setFetchImpl(async (url, init) => {
    if (url === `${gateway}/session/challenge`) return Response.json({ challenge: "pnl-test" });
    if (url === `${gateway}/session`) return Response.json({ token: "pnl-session", expiresAt: Date.now() + 3_600_000 });
    expect(url).toBe(`${gateway}/market/wallet/${address}/pnl`);
    expect(init?.headers?.authorization).toBe("Bearer pnl-session");
    return requests();
  });
  return requests;
}

async function render(element: ReactNode) {
  await act(async () => {
    tree = create(<QueryClientProvider client={queryClient}>{element}</QueryClientProvider>);
  });
}

async function settleWallet(address: string) {
  const query = queryClient.getQueryCache().find({ queryKey: ["market", gateway, useBond.getState().identity?.did, "wallet-pnl", address] });
  expect(query).toBeDefined();
  await act(async () => { await query?.promise?.catch(() => undefined); });
}

function button(title: string) {
  const result = tree.root.findAllByType(Button).find((node) => node.props.title === title);
  if (!result) throw new Error(`Missing button: ${title}`);
  return result;
}

function textOf(node: ReactTestRendererJSON | string | null): string {
  if (typeof node === "string") return node;
  return node?.children?.map(textOf).join("\n") ?? "";
}

function display() {
  const rendered = tree.toJSON();
  return (Array.isArray(rendered) ? rendered : [rendered]).map(textOf).join("\n");
}

beforeAll(() => notifyManager.setScheduler(queueMicrotask));
afterAll(() => notifyManager.setScheduler((notify) => { setTimeout(notify, 0); }));

beforeEach(() => {
  mockParams = { roomId };
  mockRouter.push.mockClear();
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => slots.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { slots.set(key, value); });
});

afterEach(async () => {
  if (tree) await act(async () => { tree.unmount(); });
  queryClient.clear();
  slots.clear();
  useBond.setState(initialState, true);
  setFetchImpl(null);
  invalidateSession();
});

it("shares from the room button as a signed node and rechecks it through Bond", async () => {
  const { device, storage } = installIdentity();
  const binding = bindingFor(device);
  await saveBinding(binding);
  const address = binding.walletAddress;
  const snapshot = { ...contract, address };
  const fetch = fakeWallet(address, () => Response.json(snapshot));
  await render(<RoomScreen />);
  const posted = Promise.withResolvers<void>();
  const unsubscribe = useBond.subscribe((state) => {
    if (state.nodes[roomId]?.length) posted.resolve();
  });
  try {
    const press = button("Share my PnL").props.onPress;
    await act(async () => { press(); press(); await posted.promise; });
    await settleWallet(address);
  } finally {
    unsubscribe();
  }

  const [node, ...others] = await storage.nodesForRoom(roomId);
  expect(others).toEqual([]);
  expect(verifyNode(node)).toBe("verified");
  expect(isType(node, "pnl_card") && node.payload).toStrictEqual({ snapshot, binding });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(display()).toContain("Checked live · 2026-12-11 12:30:00 UTC");
  expectSingleMarketCredit(tree.root.findByType(PnlReceipt));
});

it("offers Wallet if the member has not bound a wallet and posts nothing", async () => {
  const { storage } = installIdentity();
  const fetch = fakeWallet(contract.address, () => Response.json(contract));
  await render(<RoomScreen />);
  await act(async () => { button("Share my PnL").props.onPress(); });
  expect(display()).toContain("bind it to your identity");
  await act(async () => { button("Open Wallet").props.onPress(); });
  expect(mockRouter.push).toHaveBeenCalledWith("/wallet");
  expect(fetch).not.toHaveBeenCalled();
  expect(await storage.nodesForRoom(roomId)).toEqual([]);
});

it("refuses stale data and a wallet that was rebound while sharing", async () => {
  const { device, storage } = installIdentity();
  const binding = bindingFor(device);
  await saveBinding(binding);
  const snapshot = { ...contract, address: binding.walletAddress };
  fakeWallet(binding.walletAddress, () => Response.json({ ...snapshot, stale: true }));
  await expect(useBond.getState().sharePnl(roomId, null)).rejects.toThrow("Fresh PnL is unavailable");

  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  fakeWallet(binding.walletAddress, () => { requested.resolve(); return response.promise; });
  const pending = expect(useBond.getState().sharePnl(roomId, null)).rejects.toThrow("wallet binding changed");
  await requested.promise;
  await saveBinding(bindingFor(device, 2), { allowRebind: true });
  response.resolve(Response.json(snapshot));
  await pending;
  expect(await storage.nodesForRoom(roomId)).toEqual([]);
});

it("keeps the wallet lookup and room receipt private when sharing is declined", async () => {
  const { device, storage } = installIdentity();
  const binding = bindingFor(device);
  await saveBinding(binding);
  const fetch = fakeWallet(binding.walletAddress, () => Response.json(contract));
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, method: "pin", trigger: "unlockKey", outcome: "cancelled" });
  await expect(useBond.getState().sharePnl(roomId, null)).rejects.toThrow("Signing was not approved");
  expect(fetch).not.toHaveBeenCalled();
  expect(await storage.nodesForRoom(roomId)).toEqual([]);
});

it("shows signed gains and losses then exact changes, with no live label on a stale recheck", async () => {
  installIdentity(); // A different device reads without the sender's wallet binding in storage.
  const sender = generateKeypair();
  const binding = bindingFor(sender);
  const address = binding.walletAddress;
  const snapshot = readMarketWalletPnl({ ...contract, address });
  const node = createSignedNode({
    roomId, parentId: null, lamport: 1, type: "pnl_card", payload: { snapshot, binding },
    author: { did: sender.did, displayName: "Peer", kind: "human" },
  }, sender.secretKey);
  const latest = {
    ...snapshot,
    asOf: "2026-12-11T12:31:00.000Z",
    fetchedAt: "2026-12-11T12:31:00.000Z",
    totalRealizedPnlUsd: "8673679.611937829",
    totalUnrealizedPnlUsd: "-1207685.5619156053",
    topTokens: snapshot.topTokens.slice().reverse(),
  };
  const fetch = fakeWallet(address, () => Response.json(snapshot));
  const viewer = useBond.getState().identity?.did;
  queryClient.setQueryData(["market", gateway, viewer, "wallet-pnl", address], snapshot);
  await render(<MessageNode row={{ node, depth: 0, hiddenCount: 0 }} streaming={false} onReply={jest.fn()} onToggleCollapse={jest.fn()} />);
  await settleWallet(address);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(display()).toContain("Shared snapshot · 2026-12-11 12:30:00 UTC");
  expect(display()).toContain("+$8,673,678.36");
  expect(display()).toContain("-$1,207,685.54");
  expect(display()).toContain("SOL");
  expect(display()).toContain("Checked live · 2026-12-11 12:30:00 UTC");
  expect(display()).not.toContain("Change since shared");

  fetch.mockReturnValueOnce(Response.json(latest));
  await act(async () => { button("Check again").props.onPress(); });
  await settleWallet(address);
  expect(display()).toContain("Checked live · 2026-12-11 12:31:00 UTC");
  expect(display()).toContain("Top movers changed");
  expect(display()).toContain("Change since shared");
  expect(display()).toContain("+1.250000001 USD");
  expect(display()).toContain("-0.02 USD");
  await act(async () => { button("View wallet PnL").props.onPress(); });
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/pnl/[address]", params: { address } });

  fetch.mockReturnValueOnce(Response.json({ ...latest, stale: true }));
  await act(async () => { button("Check again").props.onPress(); });
  await settleWallet(address);
  expect(display()).toContain("Live check unavailable");
  expect(display()).not.toContain("Checked live");
  expect(display()).not.toContain("Change since shared");
});

it("loads the scanner's wallet route and all ranked movers without binding that wallet", async () => {
  installIdentity();
  mockParams = { address: contract.address };
  const fetch = fakeWallet(contract.address, () => Response.json(contract));
  await render(<ScannedWalletScreen />);
  await settleWallet(contract.address);
  expect(display()).toContain(contract.address);
  expect(display()).toContain(new Date(contract.asOf).toLocaleString());
  expect(display()).toContain("Realized");
  expect(display()).toContain("Unrealized");
  expect(display()).toContain("15 of 14,065 tokens ranked");
  for (const { symbol } of contract.topTokens) expect(display()).toContain(symbol);
  expectSingleMarketCredit(tree.root);
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { button("Look up another wallet").props.onPress(); });
  expect(mockRouter.push).toHaveBeenCalledWith("/pnl");
});

it("validates a pasted address before opening the same wallet report as the scanner", async () => {
  installIdentity();
  const fetch = fakeWallet(contract.address, () => Response.json(contract));
  await render(<WalletLookupScreen />);
  const change = tree.root.findByType(TextInput).props.onChangeText;
  await act(async () => { change("../bad-wallet"); });
  await act(async () => { button("Look up wallet").props.onPress(); });
  expect(display()).toContain("Enter a valid Solana wallet address.");
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => { change(` ${contract.address} `); });
  await act(async () => { button("Look up wallet").props.onPress(); });
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/pnl/[address]", params: { address: contract.address } });
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps sub-cent changes exact and treats padded decimal strings as equal", () => {
  const posted = readMarketWalletPnl({ ...contract, totalRealizedPnlUsd: "9007199254740993.00000001" });
  const latest = { ...posted, totalRealizedPnlUsd: "9007199254740993.00000002", totalUnrealizedPnlUsd: `${posted.totalUnrealizedPnlUsd}00` };
  expect(comparePnl(latest, posted)).toEqual({ realized: "0.00000001", unrealized: "0", moversChanged: false });
});
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
