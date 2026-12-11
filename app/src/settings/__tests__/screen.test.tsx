import AsyncStorage from "@react-native-async-storage/async-storage";
import { Linking, Platform, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { ReactElement } from "react";
import SettingsScreen from "@/app/settings";
import { CallChoice } from "@/calls/CallChoice";
import { Button } from "@/components/ui/Button";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "@/identity/keys";
import { LockGate, useProtection } from "@/protection/LockGate";
import { requireAuth } from "@/protection/gate";
import { loadBinding } from "@/solana/binding";
import { useWallet } from "@/solana/store";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-constants", () => ({ expoConfig: { version: "2.3.4", extra: { buildCommit: "8".repeat(40) } } }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ currencyCode: "CAD" }] }));
jest.mock("@/alerts/notifications", () => ({ getAlertNotificationAccess: async () => "enabled" }));
jest.mock("@/identity/storage", () => ({ loadOrCreateIdentity: async () => mockIdentity }));
jest.mock("@/store", () => ({ createStorage: () => mockStorage }));
jest.mock("@/bridge/registry", () => ({ makeAdapter: () => ({ connect: async () => ({}) }) }));
jest.mock("@/protection/gate", () => ({ ...jest.requireActual("@/protection/gate"), requireAuth: jest.fn() }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => mockSecure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockSecure.set(key, value); },
  deleteItemAsync: async (key: string) => { mockSecure.delete(key); },
}));
jest.mock("@solana-mobile/mobile-wallet-adapter-protocol-web3js", () => ({
  transact: (session: (wallet: typeof mockWallet) => unknown) => session(mockWallet),
}));

const device = generateKeypair();
const mockIdentity = { identity: { did: device.did, kind: "human", displayName: "Mira" }, secretKey: device.secretKey, assurance: "device" };
const mockSecure = new Map<string, string>();
const mockRouter = { back: jest.fn(), canGoBack: () => true, push: jest.fn(), replace: jest.fn() };
const mockWallet = { authorize: jest.fn(), signMessages: jest.fn(), deauthorize: jest.fn() };
let mockStorage: MemoryStorage;
let tree: ReactTestRenderer | null;

beforeEach(async () => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, "OS", "android");
  mockStorage = new MemoryStorage();
  mockSecure.clear();
  await AsyncStorage.clear();
  useBond.setState(useBond.getInitialState(), true);
  useWallet.setState({ ...useWallet.getInitialState(), available: true }, true);
  useProtection.setState(useProtection.getInitialState(), true);
  jest.mocked(requireAuth).mockResolvedValue({ ok: true, trigger: "unlockKey", method: "pin", outcome: "granted" });
});

afterEach(async () => {
  await close();
  jest.restoreAllMocks();
});

async function close() {
  await act(async () => tree?.unmount());
  tree = null;
}

async function show(element: ReactElement = <SettingsScreen />) {
  await act(async () => { tree = create(element); });
}

async function restartBond() {
  await close();
  useBond.setState(useBond.getInitialState(), true);
  await useBond.getState().init();
  await show();
}

const findText = (value: string) => tree!.root.findAllByType(Text).find(({ props }) => [props.children].flat().join("") === value);
const button = (title: string) => tree!.root.findAllByType(Button).find(({ props }) => props.title === title)!;
const choice = (label: string) => tree!.root.findAllByType(CallChoice).find(({ props }) => props.label === label)!;
function kindSwitch(label: string) {
  const control = tree!.root.findAllByProps({ accessibilityLabel: label }).find(({ props }) => typeof props.onValueChange === "function");
  if (!control) throw new Error(`Missing ${label} switch`);
  return control;
}
const press = (title: string) => act(async () => button(title).props.onPress());
const select = (label: string) => act(async () => choice(label).props.onPress());

it("restores transaction and fiat selections without opting old call-only data into real payments", async () => {
  await mockStorage.setItem("bond.callCluster", "mainnet-beta");
  await mockStorage.setItem("bond.fiatCurrency", "BTC");
  await restartBond();
  expect(choice("Devnet").props.selected).toBe(true);
  expect(useBond.getState().callCluster).toBe("mainnet-beta");
  expect(choice("Phone currency (CAD)").props.selected).toBe(true);

  await select("Mainnet");
  await press("Use Mainnet");
  await select("EUR");
  await restartBond();
  expect(choice("Mainnet").props.selected).toBe(true);
  expect(choice("EUR").props.selected).toBe(true);
  expect(useBond.getState().transactionCluster).toBe("mainnet-beta");

  await select("Devnet");
  await select("Phone currency (CAD)");
  await restartBond();
  expect(choice("Devnet").props.selected).toBe(true);
  expect(useBond.getState().callCluster).toBe("devnet");
  expect(choice("Phone currency (CAD)").props.selected).toBe(true);
});

it("keeps each alert switch on or off after reopening settings", async () => {
  const labels = ["Price above", "Price below", "Price move", "Liquidity drop"];
  await show();
  for (const label of labels) expect(kindSwitch(label).props.value).toBe(true);
  for (const label of ["Price below", "Liquidity drop"]) {
    await act(async () => kindSwitch(label).props.onValueChange(false));
  }
  await close();
  await show();
  expect(labels.map((label) => kindSwitch(label).props.value)).toEqual([true, false, true, false]);
  await act(async () => kindSwitch("Price below").props.onValueChange(true));
  await close();
  await show();
  expect(labels.map((label) => kindSwitch(label).props.value)).toEqual([true, true, true, false]);
});

it("uses Bond Protection for the lock, shows its saved method and locks a fresh launch", async () => {
  await show(<LockGate><SettingsScreen /></LockGate>);
  expect(findText("Unlock method: Off")).toBeDefined();
  await press("Manage app lock");
  expect(mockRouter.push).toHaveBeenCalledWith("/protection");
  await act(async () => { await useProtection.getState().setMethod("openApp", "pin"); });
  expect(findText("Unlock method: PIN")).toBeDefined();
  expect(findText("Bond is locked")).toBeUndefined();

  await close();
  useProtection.setState(useProtection.getInitialState(), true);
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, trigger: "openApp", method: "pin", outcome: "cancelled" });
  await show(<LockGate><SettingsScreen /></LockGate>);
  expect(findText("Unlock method: PIN")).toBeDefined();
  expect(findText("Bond is locked")).toBeDefined();
  expect(requireAuth).toHaveBeenCalledWith("openApp");
});

function selectWallet(key: ReturnType<typeof generateKeypair>, token: string) {
  mockWallet.authorize.mockImplementation(async (request: { auth_token?: string }) => ({
    accounts: [{ address: Buffer.from(key.publicKey).toString("base64") }],
    auth_token: request.auth_token ? `${token}-renewed` : token,
  }));
  mockWallet.signMessages.mockImplementation(async ({ payloads }: { payloads: Uint8Array[] }) => [signBytes(payloads[0], key.secretKey)]);
}

it("keeps the current wallet until a rebind verifies and restores the replacement after restart", async () => {
  const first = generateKeypair();
  const replacement = generateKeypair();
  const firstAddress = publicKeyToSolanaAddress(first.publicKey);
  const replacementAddress = publicKeyToSolanaAddress(replacement.publicKey);
  selectWallet(first, "first-session");
  await restartBond();
  await press("Bind wallet");
  expect(findText(firstAddress)).toBeDefined();
  expect(await loadBinding(device.did)).toMatchObject({ walletAddress: firstAddress, version: 1 });

  mockWallet.authorize.mockClear();
  await press("Rebind wallet");
  await press("Cancel rebind");
  expect(mockWallet.authorize).not.toHaveBeenCalled();
  await press("Rebind wallet");
  selectWallet(replacement, "new-session");
  mockWallet.signMessages.mockRejectedValueOnce(new Error("Signing cancelled"));
  await press("Choose new wallet");
  expect(findText("Signing cancelled")).toBeDefined();
  expect(useWallet.getState().connectedAddress).toBe(firstAddress);
  expect(await loadBinding(device.did)).toMatchObject({ walletAddress: firstAddress, version: 1 });

  jest.mocked(requireAuth).mockClear();
  await press("Choose new wallet");
  expect(requireAuth).toHaveBeenCalledTimes(1);
  expect(requireAuth).toHaveBeenCalledWith("unlockKey", { reason: "rebind your wallet" });
  expect(findText(replacementAddress)).toBeDefined();
  expect(await loadBinding(device.did)).toMatchObject({ walletAddress: replacementAddress, version: 2 });
  await close();
  useWallet.setState({ ...useWallet.getInitialState(), available: true }, true);
  await show();
  expect(findText(replacementAddress)).toBeDefined();
  expect(useWallet.getState().authToken).toBe("new-session-renewed");
});

it("shows the build identity and opens the Coingecko credit and API terms", async () => {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  await show();
  expect(findText("Version 2.3.4")).toBeDefined();
  expect(findText("8".repeat(40))).toBeDefined();
  expect(findText("Data and privacy")).toBeDefined();
  await act(async () => findText("Powered by Coingecko API")!.props.onPress());
  await act(async () => findText("Coingecko API terms")!.props.onPress());
  expect(open.mock.calls).toEqual([
    ["https://www.coingecko.com/en/api/?utm_source=bond-markets&utm_medium=referral"],
    ["https://www.coingecko.com/en/api_terms"],
  ]);
});
