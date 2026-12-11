import { act, create, type ReactTestRenderer } from "react-test-renderer";
import safety from "../../../../server/test/contracts/market-safety.json";
import pnl from "../../../../server/test/contracts/market-wallet-pnl.json";
import TokenScreen from "../../app/token/[address]";
import WalletPnl from "../../app/pnl/[address]";
import { Button } from "../../components/ui/Button";
import { readMarketSafety, readMarketWalletPnl } from "../../market/contracts";
import { formatPriceUsd } from "../../market/format";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({ address: mockAddress, section: "safety" }) }));
jest.mock("../../market/hooks", () => ({
  useMarketSafety: (address: unknown) => mockSafety(address),
  useMarketWalletPnl: (address: unknown) => mockPnl(address),
}));

let mockAddress: unknown;
const mockRouter = { replace: jest.fn(), setParams: jest.fn(), canGoBack: () => false };
const mockSafety = jest.fn();
const mockPnl = jest.fn();
let tree: ReactTestRenderer;

afterEach(() => {
  act(() => tree?.unmount());
  jest.clearAllMocks();
});

it("shows the scanned token’s safety reasons, verdict, data time and source", () => {
  mockAddress = safety.address;
  mockSafety.mockReturnValue({ data: readMarketSafety(safety), error: null });
  act(() => { tree = create(<TokenScreen />); });
  expect(mockSafety).toHaveBeenCalledWith(safety.address);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain(safety.verdict.toUpperCase());
  expect(text).toContain(safety.reasons[0].text);
  expect(text).toContain(new Date(safety.asOf).toLocaleString());
  expect(text).toContain(safety.attribution.text);
  act(() => tree.root.findByProps({ title: "View token details" }).props.onPress());
  expect(mockRouter.setParams).toHaveBeenCalledWith({ section: "details" });
});

it("shows signed PnL totals only from the requested wallet and links back to token safety", () => {
  mockAddress = pnl.address;
  mockPnl.mockReturnValue({ data: readMarketWalletPnl({ ...pnl, stale: true }), error: null });
  act(() => { tree = create(<WalletPnl />); });
  expect(mockPnl).toHaveBeenCalledWith(pnl.address);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain(pnl.address);
  expect(text).toContain(formatPriceUsd(pnl.totalRealizedPnlUsd));
  expect(text).toContain(formatPriceUsd(pnl.totalUnrealizedPnlUsd));
  expect(text).toContain("Cached as of");
  expect(text).toContain(pnl.attribution.text);
  act(() => tree.root.findByProps({ title: "Check this address as a token" }).props.onPress());
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: pnl.address, section: "safety" } });
});

it("validates deep-link params and provides loading and retry states", () => {
  mockAddress = [pnl.address, safety.address];
  const refetch = jest.fn();
  mockPnl.mockReturnValue({ error: null, refetch });
  act(() => { tree = create(<WalletPnl />); });
  expect(mockPnl).toHaveBeenCalledWith(null);
  expect(JSON.stringify(tree.toJSON())).toContain("Scan a valid Solana address");
  mockAddress = pnl.address;
  act(() => tree.update(<WalletPnl />));
  expect(tree.root.findByProps({ accessibilityLabel: "Loading Wallet PnL" })).toBeDefined();
  mockPnl.mockReturnValue({ error: new Error("Check your connection."), refetch });
  act(() => tree.update(<WalletPnl />));
  expect(JSON.stringify(tree.toJSON())).toContain("Check your connection.");
  act(() => tree.root.findAllByType(Button).find((b) => b.props.title === "Retry report")!.props.onPress());
  expect(refetch).toHaveBeenCalledTimes(1);
});
