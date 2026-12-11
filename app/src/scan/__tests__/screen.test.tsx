import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { AppState, Linking, TextInput, type AppStateStatus } from "react-native";
import { CameraView } from "expo-camera";
import ScanScreen from "../../app/scan";
import MarketsTab from "../../app/(tabs)/markets";
import { Composer } from "../../components/thread/Composer";
import { Button } from "../../components/ui/Button";
import { MarketClientError } from "../../market/client";
import { useBond } from "../../state/store";
import { USDC_DEVNET_MINT, USDC_MAINNET_MINT } from "../../solana/config";
import { useWallet } from "../../solana/store";
import token from "../../../../server/test/contracts/market-token.json";
import walletPnl from "../../../../server/test/contracts/market-wallet-pnl.json";
import issued from "../../../../server/test/contracts/room-invite.json";
import { inviteLinks } from "../../rooms/invite-links";

jest.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [mockPermission, mockRequest, mockRefresh],
}));
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter, useLocalSearchParams: () => mockParams, useIsFocused: () => mockFocused,
}));
jest.mock("../../market/hooks", () => ({
  ...jest.requireActual("../../market/hooks"),
  useMarketSearch: () => ({}),
  useMarketToken: (addr: string | null) => mockToken(addr),
  useMarketPoolToken: (addr: string | null) => mockPool(addr),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const mockRouter = { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn(), canGoBack: () => true, back: jest.fn() };
const mockToken = jest.fn();
const mockPool = jest.fn();
const mockRequest = jest.fn();
const mockRefresh = jest.fn();
let mockPermission: { granted: boolean; canAskAgain: boolean } | null;
let mockFocused: boolean;
let mockParams: { roomId?: string };
const room = { id: "01J5MBPCMZSGS1KNFF7H4RW2CY", title: "Crew", createdAt: token.asOf };
const mint = token.token.address;
const wallet = walletPnl.address;
const pay = `solana:${wallet}?amount=0.000001&spl-token=${USDC_DEVNET_MINT}&label=Crew&message=Tea`;
const mockSend = jest.fn();
const originalBond = useBond.getState();
const originalWallet = useWallet.getState();
const originalAppState = AppState.currentState;
let tree: ReactTestRenderer;

function render(element = <ScanScreen />) {
  act(() => { tree = create(element); });
}
function scan(data: string) {
  act(() => tree.root.findByType(CameraView).props.onBarcodeScanned({ type: "qr", data }));
}
function button(title: string) {
  const target = tree.root.findAllByType(Button).find((node) => node.props.title === title);
  if (!target) throw new Error(`Missing button: ${title}`);
  return target;
}
function press(title: string) {
  act(() => button(title).props.onPress());
}
function screenText() {
  return JSON.stringify(tree.toJSON());
}

beforeEach(() => {
  jest.clearAllMocks();
  AppState.currentState = "active";
  mockParams = {};
  mockFocused = true;
  mockPermission = { granted: true, canAskAgain: true };
  mockToken.mockReturnValue({ data: undefined });
  mockPool.mockReturnValue({ data: undefined });
  mockRequest.mockResolvedValue(undefined);
  mockRefresh.mockResolvedValue(undefined);
  mockSend.mockResolvedValue(undefined);
  useBond.setState({ rooms: [room], sendPayment: mockSend });
});

afterEach(() => {
  act(() => tree?.unmount());
  AppState.currentState = originalAppState;
  useBond.setState(originalBond);
  useWallet.setState(originalWallet);
  jest.restoreAllMocks();
});

it("explains the permission before requesting it and offers settings after permanent denial", async () => {
  mockPermission = { granted: false, canAskAgain: true };
  const settings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
  render();
  expect(tree.root.findAllByType(CameraView)).toHaveLength(0);
  expect(screenText()).toContain("Bond uses the camera to read the QR code");
  expect(mockRequest).not.toHaveBeenCalled();
  await act(async () => { await button("Allow camera").props.onPress(); });
  expect(mockRequest).toHaveBeenCalledTimes(1);
  mockPermission = { granted: false, canAskAgain: false };
  act(() => tree.update(<ScanScreen />));
  await act(async () => { await button("Open settings").props.onPress(); });
  expect(settings).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

it("mounts only while focused and active and rechecks permission on return", () => {
  let changed!: (state: AppStateStatus) => void;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, callback) => {
    changed = callback;
    return { remove: jest.fn() };
  });
  render();
  expect(tree.root.findByType(CameraView).props.barcodeScannerSettings).toEqual({ barcodeTypes: ["qr"] });
  AppState.currentState = "background";
  act(() => changed("background"));
  expect(tree.root.findAllByType(CameraView)).toHaveLength(0);
  AppState.currentState = "active";
  act(() => changed("active"));
  expect(mockRefresh).toHaveBeenCalledTimes(2);
  mockFocused = false;
  act(() => tree.update(<ScanScreen />));
  expect(tree.root.findAllByType(CameraView)).toHaveLength(0);
});

it("pauses on unreadable codes, recovers from camera failure and consumes one raw QR event", () => {
  render();
  act(() => tree.root.findByType(CameraView).props.onMountError({ message: "camera busy" }));
  expect(screenText()).toContain("Close any other app using it");
  press("Try camera again");
  scan("https://other.test/not-a-token");
  expect(tree.root.findAllByType(CameraView)).toHaveLength(0);
  expect(mockRouter.replace).not.toHaveBeenCalled();
  press("Scan again");
  const read = tree.root.findByType(CameraView).props.onBarcodeScanned;
  const qr = { type: "qr", data: "Display title", raw: `https://pump.fun/coin/${mint}` };
  act(() => {
    read({ ...qr, type: "ean13" });
    expect(mockRouter.replace).not.toHaveBeenCalled();
    read(qr);
    read(qr);
  });
  expect(mockRouter.replace).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: mint, section: "safety" } });
});

it("opens join with the exact room and opaque invitation", () => {
  render();
  scan(inviteLinks(issued).native);
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/join/[room]", params: { room: issued.roomId, t: issued.token } });
});

it("opens the base token of a matched pool instead of treating the pool as a mint", () => {
  mockPool.mockReturnValue({ data: { address: mint } });
  render();
  scan(`https://dexscreener.com/solana/${token.token.topPool.address}`);
  expect(mockPool).toHaveBeenCalledWith(token.token.topPool.address);
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: mint, section: "safety" } });
});

it("offers retry when the pool has no matching base token", () => {
  const refetch = jest.fn();
  mockPool.mockReturnValue({ isSuccess: true, data: null, refetch });
  render();
  scan(`https://dexscreener.com/solana/${token.token.topPool.address}`);
  expect(mockRouter.replace).not.toHaveBeenCalled();
  press("Retry lookup");
  expect(refetch).toHaveBeenCalledTimes(1);
});

it("routes a listed bare mint to safety", () => {
  mockToken.mockReturnValue({ data: token });
  render();
  scan(mint);
  expect(mockToken).toHaveBeenCalledWith(mint);
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: mint, section: "safety" } });
});

it("checks a pasted mint without camera permission and rejects invalid input", () => {
  mockPermission = { granted: false, canAskAgain: true };
  render();
  const input = tree.root.findByType(TextInput);
  act(() => input.props.onChangeText("not a mint"));
  press("Check pasted token");
  expect(screenText()).toContain("Paste a valid Solana token address");
  expect(mockRouter.replace).not.toHaveBeenCalled();
  act(() => input.props.onChangeText(` ${mint}\n`));
  press("Check pasted token");
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: mint, section: "safety" } });
  expect(mockRequest).not.toHaveBeenCalled();
});

it("opens PnL on a token miss but keeps both choices on a network error", () => {
  mockToken.mockReturnValue({ isError: true, error: new MarketClientError("network") });
  render();
  scan(wallet);
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(button("Check token safety")).toBeDefined();
  press("View wallet PnL");
  const target = { pathname: "/pnl/[address]", params: { address: wallet } };
  expect(mockRouter.replace).toHaveBeenCalledWith(target);
  press("Scan again");
  mockToken.mockReturnValue({ isError: true, error: new MarketClientError("not_found") });
  scan(wallet);
  expect(mockRouter.replace).toHaveBeenLastCalledWith(target);
  expect(mockRouter.replace).toHaveBeenCalledTimes(2);
});

it("prefills the real pay sheet, requires a room and only sends on explicit confirmation", async () => {
  render();
  scan(pay);
  expect(screenText()).toContain("Choose a room for the receipt");
  press(room.title);
  expect(tree.root.findByProps({ testID: "pay-recipient-input" }).props.value).toBe(wallet);
  expect(tree.root.findByProps({ testID: "pay-amount-input" }).props.value).toBe("0.000001");
  expect(screenText()).toContain("Tea");
  expect(mockSend).not.toHaveBeenCalled();
  expect(button("Connect wallet")).toBeDefined();
  expect(button("Send USDC").props.disabled).toBe(true);
  act(() => useWallet.setState({ connectedAddress: mint, authToken: "scanner-test-wallet" }));
  const send = button("Send USDC");
  expect(send.props.disabled).toBe(false);
  await act(async () => { send.props.onPress(); send.props.onPress(); });
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith(room.id, null, wallet, "0.000001", undefined);
  expect(mockRouter.dismissTo).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: room.id } });
});

it.each([`solana:${wallet}?amount=1`, `solana:${wallet}?amount=1&spl-token=${mint}`])("never substitutes USDC for the requested asset", (url) => {
  mockParams = { roomId: room.id };
  render();
  scan(url);
  expect(screenText()).not.toContain("Choose a room for the receipt");
  const unsupported = button("Devnet USDC only");
  expect(unsupported.props.disabled).toBe(true);
  act(() => unsupported.props.onPress());
  expect(mockSend).not.toHaveBeenCalled();
});

it("requires the selected cluster to match the scanned USDC mint", async () => {
  mockParams = { roomId: room.id };
  useWallet.setState({ connectedAddress: mint, authToken: "scanner-test-wallet" });
  render();
  scan(`solana:${wallet}?amount=1&spl-token=${USDC_MAINNET_MINT}`);
  expect(screenText()).toContain("Choose Mainnet in Settings");
  press("Devnet USDC only");
  expect(mockSend).not.toHaveBeenCalled();
  await act(async () => useBond.setState({ transactionCluster: "mainnet-beta" }));
  await act(async () => button("Send USDC").props.onPress());
  expect(mockSend).toHaveBeenCalledWith(room.id, null, wallet, "1", undefined);
});

it("opens the scanner from both the market tab and the room composer", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  render(<QueryClientProvider client={client}><MarketsTab /></QueryClientProvider>);
  press("Scan a QR code");
  expect(mockRouter.push).toHaveBeenCalledWith("/scan");
  press("Browse the Skills Market");
  expect(mockRouter.push).toHaveBeenCalledWith("/market");
  act(() => tree.update(<Composer roomId={room.id} agents={[]} replyingTo={null} onCancelReply={jest.fn()} onSend={jest.fn()} />));
  client.clear();
  act(() => tree.root.findByProps({ testID: "composer-scan" }).props.onPress());
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/scan", params: { roomId: room.id } });
});
