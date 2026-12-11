import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { FlatList, StyleSheet, Text, TextInput } from "react-native";
import { Polyline } from "react-native-svg";
import RoomScreen from "@/app/room/[roomId]/index";
import { generateKeypair, publicKeyToSolanaAddress } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import * as market from "@/market/client";
import { readMarketPrices, readMarketSafety, readMarketSearch, readMarketToken } from "@/market/contracts";
import { isType } from "@/model/messages";
import type { BondNode } from "@/model/node";
import { tokenCardSnapshot } from "@/model/token-card";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import pricesJson from "../../../../../server/test/contracts/market-prices.json";
import safetyJson from "../../../../../server/test/contracts/market-safety.json";
import searchJson from "../../../../../server/test/contracts/market-search.json";
import tokenJson from "../../../../../server/test/contracts/market-token.json";

const mockPush = jest.fn();
const mockRoom = "01KBZQPZNP0M27MAP1HP1SK9Q5";
let mockScheme = "light";
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ roomId: mockRoom }), useIsFocused: () => true, useRouter: () => ({ push: mockPush }),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/hooks/use-color-scheme", () => ({ useColorScheme: () => mockScheme }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const token = readMarketToken(tokenJson);
const search = readMarketSearch(searchJson);
const prices = readMarketPrices(pricesJson);
const safety = readMarketSafety(safetyJson);
const snapshot = tokenCardSnapshot(token)!;
const stored = useBond.getInitialState();
let client: QueryClient;
let tree: ReactTestRenderer;

function fakeMarket() {
  const unused = async () => { throw new Error("Unexpected market read"); };
  const fake = {
    search: jest.fn(async () => search),
    resolvePool: jest.fn(async () => search.results[1]),
    token: jest.fn(async (address: string) => ({ ...token, token: { ...token.token, address } })),
    safety: jest.fn(async (address: string) => ({ ...safety, address })),
    prices: jest.fn(async (mints: readonly string[]) => ({ ...prices, prices: mints.map((address) => ({
      ...prices.prices[1], address, priceUsd: "0.000012345",
    })) })),
    ohlcv: unused, priceAt: unused, trending: unused, newPools: unused, screen: unused, stocks: unused,
  } satisfies market.MarketClient;
  jest.spyOn(market, "createMarketClient").mockReturnValue(fake);
  return fake;
}

async function openRoom(nodes: BondNode[] = []) {
  useBond.setState({ nodes: { [mockRoom]: nodes } });
  await act(async () => { tree = create(<QueryClientProvider client={client}><RoomScreen /></QueryClientProvider>); });
}

// Native layout supplies the viewability event on a phone. Feed it to the actual room list.
async function showRows(indexes: number[]) {
  const list = tree.root.findByType(FlatList);
  const viewableItems = indexes.map((index) => ({ item: list.props.data[index], index, isViewable: true }));
  await act(async () => list.props.onViewableItemsChanged({ viewableItems, changed: viewableItems }));
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("The room did not reach the expected state");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}

function card(address: string, index = 0): BondNode {
  return {
    id: `card${index}`, parentId: null, roomId: mockRoom, lamport: index + 1, createdAt: snapshot.snapshotAt,
    author: { did: "did:bond:scout", kind: "agent", displayName: "Scout" }, type: "token_card",
    payload: { ...snapshot, snapshotPriceUsd: "0.00001000", address },
  };
}

function sendButton() {
  return tree.root.findAllByProps({ testID: "composer-send" })[0];
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  mockScheme = "light";
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, storage: new MemoryStorage(), identity: { did, kind: "human", displayName: "Mira" },
    secretKey, rooms: [{ id: mockRoom, title: "Crew", createdAt: snapshot.snapshotAt }],
    openRoomSync: async () => {}, closeRoomSync: () => {},
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  client.clear();
  useBond.setState(stored, true);
  jest.restoreAllMocks();
  mockPush.mockClear();
});

it.each(["light", "dark"])("renders the signed baseline and live market data in %s mode", async (scheme) => {
  mockScheme = scheme;
  fakeMarket();
  await openRoom([card(snapshot.address)]);
  await showRows([0]);
  await until(() => tree.root.findAllByType(Polyline).length > 0);
  const out = tree.root.findAllByType(Text).map((n) => n.props.children);
  for (const value of ["$0.00001235", "Posted price $0.00001000", "Since posted +23.45%", "24h -4.67%",
    "Liquidity", "FDV", "24h volume", "$3.11M", "$1.31B", "$2.60M", "Top pool: JUP / SOL · meteora", "Safety: caution",
    "2026-12-11 12:30:00 UTC", token.attribution.text, "Unsigned", "AGENT"]) expect(out).toContain(value);
  const textColor = (s: string) => StyleSheet.flatten(tree.root.findAllByType(Text).find((n) => n.props.children === s)!.props.style).color;
  expect(textColor("Since posted +23.45%")).toBe(scheme === "light" ? "#078A5C" : "#3BF0A6");
  expect(textColor("24h -4.67%")).toBe(scheme === "light" ? "#E0294A" : "#FF5C7A");
  expect(tree.root.findByType(Polyline).props.points.split(" ")).toHaveLength(token.token.spark.length);
  await act(async () => tree.root.findAllByProps({ testID: "open-token-card" })[0].props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: snapshot.address } });
});

it("prices 20 visible cards in one request and changes the batch when the viewport moves", async () => {
  const fake = fakeMarket();
  const mints = Array.from({ length: 20 }, (_, i) => publicKeyToSolanaAddress(new Uint8Array(32).fill(i + 1)));
  await openRoom(mints.map(card));
  expect(fake.prices).not.toHaveBeenCalled();
  await showRows(mints.map((_, i) => i));
  expect(fake.prices.mock.calls.map(([batch]) => batch)).toEqual([[...mints].sort()]);
  await showRows([19, 1, 1]);
  await showRows([1, 19]);
  expect(fake.prices.mock.calls.map(([batch]) => batch)).toEqual([[...mints].sort(), [mints[1], mints[19]].sort()]);
});

it.each(["symbol", "pool", "mint"])("posts a %s reference through the composer with the quote at send time", async (kind) => {
  const fake = fakeMarket();
  await openRoom();
  const mint = snapshot.address;
  const body = kind === "symbol" ? "Watching $JUP" : kind === "pool" ? `https://dexscreener.com/solana/${token.token.topPool!.address}` : mint;
  const input = tree.root.findByType(TextInput);
  await act(async () => input.props.onChangeText(body));
  await until(() => sendButton().props.accessibilityLabel === "Send token card" && !sendButton().props.disabled);
  const atSend = { ...token, asOf: "2026-12-11T12:32:00.000Z", token: { ...token.token, priceUsd: "0.2000011111" } };
  fake.token.mockResolvedValueOnce(atSend);
  await act(async () => { await sendButton().props.onPress(); });
  const [node] = await useBond.getState().storage!.nodesForRoom(mockRoom);
  expect(isType(node, "token_card")).toBe(true);
  expect(verifyNode(node)).toBe("verified");
  expect(node.payload).toMatchObject({ body, address: mint, symbol: "JUP", snapshotPriceUsd: atSend.token.priceUsd, snapshotAt: atSend.asOf });
  expect(tree.root.findByType(TextInput).props.value).toBe("");
  if (kind === "pool") expect(fake.resolvePool).toHaveBeenCalledWith(token.token.topPool!.address, expect.anything());
});

it("keeps a draft when its send-time quote is stale and still lets the user send plain text", async () => {
  const fake = fakeMarket();
  await openRoom();
  const body = snapshot.address;
  await act(async () => tree.root.findByType(TextInput).props.onChangeText(body));
  await until(() => !sendButton().props.disabled);
  fake.token.mockResolvedValueOnce({ ...token, stale: true });
  await act(async () => { await sendButton().props.onPress(); });
  expect(await useBond.getState().storage!.nodesForRoom(mockRoom)).toHaveLength(0);
  expect(tree.root.findByType(TextInput).props.value).toBe(body);
  const textOnly = tree.root.findAllByProps({ accessibilityLabel: "Remove token card" })[0];
  await act(async () => textOnly.props.onPress());
  await act(async () => { await sendButton().props.onPress(); });
  expect(await useBond.getState().storage!.nodesForRoom(mockRoom)).toMatchObject([{ type: "text", payload: { body } }]);
});
