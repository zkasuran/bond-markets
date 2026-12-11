import { QueryClient, QueryClientProvider, environmentManager } from "@tanstack/react-query";
import { authenticateAsync, isEnrolledAsync } from "expo-local-authentication";
import { Buffer } from "buffer";
import { Platform, Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import invite from "../../../../server/test/contracts/room-invite.json";
import search from "../../../../server/test/contracts/market-search.json";
import { activate } from "../../../test/accessibility";
import RoomsScreen from "../../app/(tabs)/index";
import Onboarding from "../../app/onboarding";
import RoomScreen from "../../app/room/[roomId]/index";
import type { SendTurnInput } from "../../bridge/adapter";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { PressableScale } from "../../components/motion/PressableScale";
import { Button } from "../../components/ui/Button";
import { didToSolanaAddress, generateKeypair, signBytes } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { loadOrCreateIdentity } from "../../identity/storage";
import { readPersonalWatchlist } from "../../market/personal-watchlist";
import { clearAuthCache, hasPin, setPinPrompter } from "../../protection/gate";
import { useProtection } from "../../protection/LockGate";
import { PinPad } from "../../protection/PinPad";
import { DEFAULT_POLICY, loadProtectionPolicy } from "../../protection/policy";
import { joinRoute } from "../../rooms/invite-links";
import { loadBinding } from "../../solana/binding";
import { useWallet } from "../../solana/store";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false };
let mockParams: Record<string, string>;
const mockSecure = new Map<string, string>();
let mockStorage: MemoryStorage;
const mockAuthorize = jest.fn();
const mockSign = jest.fn();
const mockTransact = jest.fn((action: (wallet: unknown) => unknown) => action({ authorize: mockAuthorize, signMessages: mockSign }));

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams, useIsFocused: () => true }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("../../store", () => ({ createStorage: () => mockStorage }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => mockSecure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockSecure.set(key, value); },
  deleteItemAsync: async (key: string) => { mockSecure.delete(key); },
}));
jest.mock("expo-crypto", () => ({ getRandomBytesAsync: async (size: number) => crypto.getRandomValues(new Uint8Array(size)) }));
jest.mock("expo-local-authentication", () => ({
  hasHardwareAsync: async () => true,
  isEnrolledAsync: jest.fn(),
  supportedAuthenticationTypesAsync: async () => [1],
  getEnrolledLevelAsync: async () => 3,
  SecurityLevel: { BIOMETRIC_STRONG: 3 },
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2 },
  authenticateAsync: jest.fn(),
}));
jest.mock("@solana-mobile/mobile-wallet-adapter-protocol-web3js", () => ({
  transact: (action: (wallet: unknown) => unknown) => mockTransact(action),
}));
jest.mock("../../skills/registry", () => ({ useSkills: { getState: () => ({ load: async () => {}, entitlements: {} }) } }));

const initialBond = useBond.getState();
const initialWallet = useWallet.getState();
const initialProtection = useProtection.getState();
let client: QueryClient;
let tree: ReactTestRenderer | undefined;
let wallet: ReturnType<typeof generateKeypair>;
let requests: string[];
let turns: SendTurnInput[];

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.replaceProperty(Platform, "OS", "android");
  environmentManager.setIsServer(() => false);
  clearAuthCache();
  mockParams = {};
  mockSecure.clear();
  mockStorage = new MemoryStorage();
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  requests = [];
  turns = [];
  wallet = generateKeypair();
  mockAuthorize.mockResolvedValue({
    accounts: [{ address: Buffer.from(wallet.publicKey).toString("base64") }],
    auth_token: "mock-mwa-session",
  });
  mockSign.mockImplementation(async ({ payloads }: { payloads: Uint8Array[] }) => [signBytes(payloads[0], wallet.secretKey)]);
  jest.mocked(isEnrolledAsync).mockResolvedValue(true);
  jest.mocked(authenticateAsync).mockResolvedValue({ success: true });
  const device = await loadOrCreateIdentity();
  useWallet.setState({ ...initialWallet, available: true });
  useProtection.setState({ ...initialProtection, policy: DEFAULT_POLICY, ready: true });
  useBond.setState({
    ...initialBond, ...device, ready: true, storage: mockStorage, openRoomSync: async () => false,
    bridges: [{
      id: "bond", kind: "bond", displayName: "Bond gateway", config: { baseUrl: bondGatewayBaseUrl() }, status: "connected",
      adapter: { async *sendTurn(input: SendTurnInput) { turns.push(input); yield { kind: "text", delta: "Fixture reply" }; } } as never,
    }],
  });
  setFetchImpl(async (url, init) => {
    const path = url.slice(bondGatewayBaseUrl().length);
    if (path === "/session/challenge") return Response.json({ challenge: "onboarding-search" });
    if (path === "/session") return Response.json({ token: "fixture-session", expiresAt: Date.now() + 3_600_000 });
    if (path === "/market/search?q=JUP") {
      expect(init?.headers?.authorization).toBe("Bearer fixture-session");
      requests.push(path);
      return Response.json(search);
    }
    return new Response(null, { status: 503 });
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  client.clear();
  environmentManager.setIsServer(() => typeof window === "undefined");
  invalidateSession();
  setFetchImpl(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function render(element = <Onboarding />) {
  const wrapped = <QueryClientProvider client={client}>{element}</QueryClientProvider>;
  await act(async () => {
    if (tree) tree.update(wrapped);
    else tree = create(wrapped);
  });
}

function button(title: string) {
  const control = tree!.root.findAllByType(Button).find(({ props }) => props.title === title);
  if (!control) throw new Error(`No button titled ${title}`);
  return control;
}

async function press(title: string) {
  const control = button(title);
  expect(control.props.disabled || control.props.loading || false).toBe(false);
  await act(async () => { await control.props.onPress(); });
}

function choice(label: string) {
  const control = tree!.root.findAllByType(PressableScale).find(({ props }) => props.accessibilityLabel === label);
  if (!control) throw new Error(`No control labelled ${label}`);
  return control;
}

async function tap(label: string) {
  const control = choice(label);
  expect(control.props.disabled || false).toBe(false);
  await act(async () => { await control.props.onPress(); });
}

function text() {
  return tree!.root.findAllByType(Text).flatMap(({ props }) => props.children).join(" ");
}

async function skipToProtection() {
  await render();
  await press("Continue");
  await press("Skip wallet");
}

async function useNoLock() {
  await tap("No app lock");
  await press("Continue");
}

async function searchForJup() {
  await act(async () => tree!.root.findByType(TextInput).props.onChangeText("$JUP"));
  await act(async () => { await jest.advanceTimersByTimeAsync(250); });
  const query = client.getQueryCache().find({ queryKey: ["market", bondGatewayBaseUrl(), useBond.getState().identity!.did, "search", "JUP"] });
  expect(query).toBeDefined();
  await act(async () => { await query!.promise; await jest.advanceTimersByTimeAsync(1); });
}

it("shows the same device key two ways, binds via MWA and saves popular and searched watches before opening Scout's room", async () => {
  const { did } = useBond.getState().identity!;
  const address = didToSolanaAddress(wallet.did);
  await render();
  expect(text()).toContain("Your market identity");
  expect(text()).toContain(did);
  expect(text()).toContain(didToSolanaAddress(did));

  await press("Continue");
  expect(text()).toContain("Mobile Wallet Adapter");
  await press("Connect wallet");
  expect(mockTransact).toHaveBeenCalledTimes(1);
  expect(mockAuthorize).toHaveBeenCalledTimes(1);
  expect(mockAuthorize.mock.calls[0][0]).toMatchObject({ chain: "solana:devnet", identity: { name: "Bond Markets" } });
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(await loadBinding(did)).toMatchObject({ did, walletAddress: address });
  expect(text()).toContain("Wallet bound to your identity");
  expect(text()).toContain(address);

  await press("Continue");
  expect(text()).toContain("Protect the app");
  expect(button("Continue").props.disabled).toBe(true);
  await useNoLock();
  expect((await loadProtectionPolicy()).methods).toEqual(DEFAULT_POLICY.methods);

  expect(text()).toContain("Pick tokens to watch");
  expect(text()).toContain("Popular on Solana");
  await tap("Watch JUP");
  await searchForJup();
  expect(requests).toEqual(["/market/search?q=JUP"]);
  expect(text()).toContain("Powered by Coingecko API");
  await tap("Watch JupSOL");
  expect(text()).toContain("2 on your watchlist");
  expect(await readPersonalWatchlist(mockStorage)).toEqual(search.results.slice(1).map(({ address, symbol }) => ({ address, symbol })));

  await press("Open market chat");
  const [room] = useBond.getState().rooms;
  expect(await mockStorage.getItem("bond.onboarded")).toBe(true);
  expect(await mockStorage.getItem("bond.rooms")).toEqual([room]);
  expect(room.title).toBe("Market chat");
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: room.id } });

  mockParams = { roomId: room.id };
  await render(<RoomScreen />);
  expect(text()).toContain("Meet @scout");
  expect(text()).toContain("What's the price of SOL?");
  expect(text()).toContain("Check JUP for safety");
  expect(await mockStorage.nodesForRoom(room.id)).toEqual([]);
  await tap("What's trending on Solana?");
  const [message] = await mockStorage.nodesForRoom(room.id);
  expect(verifyNode(message)).toBe("verified");
  expect(message.payload).toMatchObject({ body: "What's trending on Solana?", mentions: ["did:bond:scout"] });
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ agentHandle: "scout", threadId: room.id });
  await tap("Back");
  expect(mockRouter.replace).toHaveBeenLastCalledWith("/");
});

it("skips an available wallet without authorizing, signing or requiring a watch", async () => {
  await skipToProtection();
  await useNoLock();
  await press("Open market chat");
  expect(mockAuthorize).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
  expect(useWallet.getState().binding).toBeNull();
  expect(await readPersonalWatchlist(mockStorage)).toEqual([]);
  expect(useBond.getState().rooms).toHaveLength(1);
});

it("keeps a cancelled signature on the wallet step and retries with the connected account", async () => {
  mockSign.mockRejectedValueOnce(new Error("User declined"));
  await render();
  await press("Continue");
  await press("Connect wallet");
  expect(text()).toContain("Wallet binding did not finish");
  expect(await loadBinding(useBond.getState().identity!.did)).toBeNull();
  await press("Sign wallet binding");
  expect(text()).toContain("Wallet bound to your identity");
  expect(mockAuthorize.mock.calls[1][0].auth_token).toBe("mock-mwa-session");
  expect(mockAuthorize.mock.calls.filter(([request]) => !request.auth_token)).toHaveLength(1);
  await press("Continue");
  expect(text()).toContain("Protect the app");
});

it("refuses a different wallet before signing or caching a replacement during setup", async () => {
  const { did } = useBond.getState().identity!;
  await render();
  await press("Continue");
  await press("Connect wallet");
  const bound = await loadBinding(did);
  await act(async () => { useWallet.setState({ connectedAddress: null, addressBase64: null, authToken: null }); });
  mockAuthorize.mockResolvedValueOnce({
    accounts: [{ address: Buffer.from(generateKeypair().publicKey).toString("base64") }], auth_token: "other",
  });
  await press("Connect wallet");
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(useWallet.getState().connectedAddress).toBeNull();
  expect(await loadBinding(did)).toEqual(bound);
});

it("requires a matching PIN, arms the app lock and lets a device without biometrics return to bind", async () => {
  jest.mocked(isEnrolledAsync).mockResolvedValue(false);
  await render();
  await press("Continue");
  await press("Connect wallet");
  expect(text()).toContain("Tap Skip wallet and set a PIN in Protection. Then tap Back twice to return here.");
  expect(text()).not.toContain("Could not connect");
  expect(mockTransact).not.toHaveBeenCalled();
  await press("Skip wallet");
  await tap("PIN");
  await press("Continue");
  expect(text()).toContain("Choose a PIN");
  async function enterPin(pin: string) {
    await act(async () => tree!.root.findByType(PinPad).props.onChange(pin));
  }
  await enterPin("1835");
  await press("Next");
  expect(text()).toContain("Confirm your PIN");
  await enterPin("1836");
  await press("Save PIN");
  expect(text()).toContain("PINs did not match");
  expect(await hasPin()).toBe(false);
  await enterPin("1835");
  await press("Next");
  await enterPin("1835");
  await press("Save PIN");
  expect(text()).toContain("Pick tokens to watch");
  expect(await hasPin()).toBe(true);
  expect((await loadProtectionPolicy()).methods.openApp).toBe("pin");

  for (const destination of ["Protect the app", "Connect a wallet"]) {
    await activate(tree!.root, "button", "Back");
    expect(text()).toContain(destination);
  }
  const approve = jest.fn(async () => "1835");
  setPinPrompter(approve);
  try {
    await press("Connect wallet");
    expect(approve).toHaveBeenCalledTimes(1);
    expect(mockTransact).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Wallet bound to your identity");
  } finally {
    setPinPrompter(null);
  }
});

it("saves biometric protection only after approval", async () => {
  jest.mocked(authenticateAsync).mockResolvedValueOnce({ success: false, error: "user_cancel" });
  await skipToProtection();
  await tap("Fingerprint or face");
  await press("Continue");
  expect(text()).toContain("Could not verify biometrics");
  expect(useProtection.getState().policy.methods.openApp).toBe("none");
  await press("Continue");
  expect(text()).toContain("Pick tokens to watch");
  expect((await loadProtectionPolicy()).methods.openApp).toBe("biometric");
});

it("lets an unsupported device skip and keeps an incoming invite as its destination", async () => {
  const route = joinRoute({ roomId: invite.roomId, token: invite.token });
  mockParams = route.params;
  useWallet.setState({ available: false });
  await render();
  await press("Continue");
  expect(button("Connect wallet").props.disabled).toBe(true);
  await press("Skip wallet");
  await useNoLock();
  await press("Continue to invite");
  expect(useBond.getState().rooms).toEqual([]);
  expect(mockRouter.replace.mock.calls).toEqual([[route]]);
});

it("reopens a partially finished setup after restart without duplicating the starter room", async () => {
  const save = mockStorage.setItem.bind(mockStorage);
  const write = jest.spyOn(mockStorage, "setItem").mockImplementation(async (key, value) => {
    if (key === "bond.onboarded") throw new Error("storage unavailable");
    await save(key, value);
  });
  await skipToProtection();
  await useNoLock();
  await press("Open market chat");
  expect(text()).toContain("Could not finish setup");
  expect(useBond.getState().onboarded).toBe(false);
  expect(mockRouter.replace).not.toHaveBeenCalled();
  const [room] = useBond.getState().rooms;

  write.mockRestore();
  await act(async () => {
    useBond.setState({ ready: false, rooms: [], members: {}, nodes: {} });
    await useBond.getState().init();
  });
  expect(useBond.getState().members[room.id].map(({ role, handle }) => handle ?? role)).toEqual(["owner", "bond", "scout"]);
  await press("Open market chat");
  expect(useBond.getState().rooms).toEqual([room]);
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: room.id } });
});

it("adds a clearly labelled Scout demo from the empty Rooms tab", async () => {
  useBond.setState({ onboarded: true });
  await render(<RoomsScreen />);
  expect(text()).toContain("Bond Markets");
  expect(text()).toContain("No rooms yet");
  expect(button("Create your first room")).toBeDefined();
  const open = button("Open demo room").props.onPress;
  await act(async () => { await Promise.all([open(), open()]); });
  const [room] = useBond.getState().rooms;
  expect(room).toMatchObject({ marketPreset: { kind: "demo" }, title: "Market chat demo" });
  expect(await mockStorage.getItem("bond.rooms")).toEqual([room]);
  expect(await mockStorage.nodesForRoom(room.id)).toEqual([]);
  expect(mockRouter.push.mock.calls).toEqual([[{ pathname: "/room/[roomId]", params: { roomId: room.id } }]]);
  mockParams = { roomId: room.id };
  await render(<RoomScreen />);
  expect(text()).toContain("Market chat demo");
  expect(text()).toContain("Meet @scout");
});
