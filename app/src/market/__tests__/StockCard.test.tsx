import { Linking, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import stocks from "../../../../server/test/contracts/market-stocks.json";
import { MessageNode } from "../../components/thread/MessageNode";
import { generateKeypair } from "../../identity/keys";
import type { BondNode } from "../../model/node";
import { stockCardSnapshot } from "../../model/stock-card";
import { createSignedNode } from "../../state/engine";
import { readMarketStocks } from "../contracts";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const response = readMarketStocks(stocks);
const apple = response.stocks[0];
const snapshot = stockCardSnapshot(apple, apple.markets[0], response);
const { did, secretKey } = generateKeypair();
const author = { did, kind: "human" as const, displayName: "Ana" };
let tree: ReactTestRenderer;

function signedQuote(priceUsd: string, referencePriceUsd: string | null) {
  const payload = { ...snapshot, referencePriceUsd, market: { ...snapshot.market, priceUsd } };
  return createSignedNode({ roomId: "stocks", parentId: null, lamport: 1, author, type: "stock_card", payload }, secretKey);
}

function render(node: BondNode) {
  act(() => { tree = create(<MessageNode row={{ node, depth: 7, hiddenCount: 0 }} streaming={false}
    onReply={() => {}} onToggleCollapse={() => {}} />); });
  return tree.root.findAllByType(Text).flatMap(({ props }) => props.children);
}

afterEach(() => {
  act(() => tree?.unmount());
  jest.restoreAllMocks();
});

it.each([
  ["102.50", "100", "Premium: +2.50%"], ["97.50", "100", "Discount: -2.50%"], ["100", "100.00", "At reference: +0.00%"],
  ["100.0001", "100", "Premium: <+0.01%"], ["99.9999", "100", "Discount: >-0.01%"],
  ["341.11", null, "Premium or discount unavailable"], ["341.11", "0.00", "Premium or discount unavailable"],
] as const)("renders a signed %s quote against %s offline", (price, reference, expected) => {
  const labels = render(signedQuote(price, reference));
  expect(labels).toEqual(expect.arrayContaining(["Verified", "Apple (AAPL)", "Solana · Raydium (CLMM) · usd-coin",
    "Reference / share", expected, "Last trade: 2026-12-11 12:22:49 UTC", "Quote as of 2026-12-11 12:30:00 UTC", stocks.attribution.text]));
  expect(labels).toContain(reference === null || reference === "0.00" ? "Unavailable" : "$100.00");
  const source = tree.root.findAllByType(Text).find(({ props }) => props.accessibilityRole === "link" && props.children === stocks.attribution.text)!;
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  act(() => source.props.onPress());
  expect(open).toHaveBeenCalledWith(stocks.attribution.url);
});

it("withholds a changed quote from the thread", () => {
  const signed = signedQuote("98", "100");
  const labels = render({ ...signed, payload: { ...signed.payload, referencePriceUsd: "80" } });
  expect(labels).toContain("This stock quote could not be verified.");
  expect(labels).not.toContain(stocks.attribution.text);
});
