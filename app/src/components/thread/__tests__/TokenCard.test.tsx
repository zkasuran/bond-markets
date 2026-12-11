import { environmentManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { FlatList, Linking, Modal, StyleSheet, Text, TextInput } from "react-native";
import { activate, byRole, expectTouchTarget, setLargePhoneText } from "../../../../test/accessibility";
import { Image } from "expo-image";
import { Polyline } from "react-native-svg";
import RoomScreen from "@/app/room/[roomId]/index";
import { callHash } from "@/calls/payload";
import { MessageNode } from "@/components/thread/MessageNode";
import { generateKeypair, publicKeyToSolanaAddress } from "@/identity/keys";
import * as signing from "@/identity/sign";
import { signNode, verifyNode } from "@/identity/sign";
import * as market from "@/market/client";
import { readMarketPrices, readMarketSafety, readMarketSearch, readMarketToken } from "@/market/contracts";
import * as marketFormat from "@/market/format";
import { isType } from "@/model/messages";
import { isCallPayload } from "@/model/call";
import type { BondNode } from "@/model/node";
import type { RenderRow } from "@/model/thread";
import { tokenCardSnapshot } from "@/model/token-card";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import { paletteForScheme } from "@/theme";
import history from "../../../../../server/test/contracts/calls.json";
import pricesJson from "../../../../../server/test/contracts/market-prices.json";
import safetyJson from "../../../../../server/test/contracts/market-safety.json";
import searchJson from "../../../../../server/test/contracts/market-search.json";
import tokenJson from "../../../../../server/test/contracts/market-token.json";
import { expectSingleMarketCredit } from "../../../../test/market-credit";

const mockPush = jest.fn();
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
const mockRoom = "01KBZQPZNP0M27MAP1HP1SK9Q5";
let mockSafetyMint: string | string[] | undefined;
let mockScheme = "light";
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ roomId: mockRoom, safetyMint: mockSafetyMint }), useIsFocused: () => true, useRouter: () => ({ push: mockPush }),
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
    ohlcv: unused, trades: unused, priceAt: unused, trending: unused, newPools: unused, screen: unused,
    stocks: unused, walletPnl: unused, streamPrices: unused, fiat: unused,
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
  const signer = generateKeypair();
  const node: BondNode = {
    id: `card${index}`, parentId: null, roomId: mockRoom, lamport: index + 1, createdAt: snapshot.snapshotAt,
    author: { did: signer.did, kind: "agent", displayName: "Scout" }, type: "token_card",
    payload: { ...snapshot, snapshotPriceUsd: "0.00001000", address },
  };
  return { ...node, sig: signNode(node, signer.secretKey) };
}

function sendButton() {
  return tree.root.findAllByProps({ testID: "composer-send" })[0];
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  mockScheme = "light";
  mockSafetyMint = undefined;
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, storage: new MemoryStorage(), identity: { did, kind: "human", displayName: "Mira" },
    secretKey, rooms: [{ id: mockRoom, title: "Crew", createdAt: snapshot.snapshotAt }],
    openRoomSync: async () => false, closeRoomSync: () => {},
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  client.clear();
  useBond.setState(stored, true);
  jest.restoreAllMocks();
  mockPush.mockClear();
});

it("keeps an unsigned card inert without requesting its quote", async () => {
  const api = fakeMarket();
  const node = card(snapshot.address);
  delete node.sig;
  await openRoom([node]);
  await showRows([0]);
  expect(tree.root.findAllByProps({ testID: "open-token-card" })).toHaveLength(0);
  expect(api.prices).not.toHaveBeenCalled();
  expect(api.token).not.toHaveBeenCalled();
});

it.each(["light", "dark"])("renders the signed baseline and live market data in %s mode", async (scheme) => {
  mockScheme = scheme;
  jest.spyOn(Image, "getCachePathAsync").mockResolvedValue("/cache/jupiter.png");
  const fake = fakeMarket();
  const quoteAt = "2026-12-11T12:31:01.000Z";
  fake.prices.mockResolvedValue({ ...prices, asOf: quoteAt, prices: [{ ...prices.prices[1], priceUsd: "0.000012345" }] });
  fake.token.mockResolvedValue({ ...token, asOf: "2026-12-11T12:31:02.000Z" });
  fake.safety.mockResolvedValue({ ...safety, address: snapshot.address, asOf: "2026-12-11T12:31:03.000Z" });
  const device = useBond.getState();
  const signed = { ...card(snapshot.address), author: device.identity! };
  signed.sig = signNode(signed, device.secretKey!);
  await openRoom([signed]);
  await showRows([0]);
  await until(() => tree.root.findAllByType(Polyline).length > 0 &&
    tree.root.findAllByType(Text).some(({ props }) => props.children === "Safety: caution"));
  const out = tree.root.findAllByType(Text).map((n) => n.props.children);
  for (const value of ["$0.00001235", "Posted price $0.00001000", "Since posted +23.45%", "24h -4.67%",
    "Liquidity", "FDV", "24h volume", "$3.11M", "$1.31B", "$2.60M", "Top pool: JUP / SOL · meteora", "Safety: caution",
    "2026-12-11 12:30:00 UTC", "Quote as of 2026-12-11 12:31:01 UTC", "Token details as of 2026-12-11 12:31:02 UTC",
    "Safety as of 2026-12-11 12:31:03 UTC", "Verified"]) expect(out).toContain(value);
  const spoken = byRole(tree.root, "link", "Open JUP token details").props.accessibilityValue.text;
  expect(spoken).toContain("Quote as of 2026-12-11 12:31:01 UTC");
  expect(spoken).toContain("Token details as of 2026-12-11 12:31:02 UTC");
  expect(spoken).toContain("Safety as of 2026-12-11 12:31:03 UTC");
  expectSingleMarketCredit(tree.root.findByProps({ testID: "token-card" }));
  const textColor = (s: string) => StyleSheet.flatten(tree.root.findAllByType(Text).find((n) => n.props.children === s)!.props.style).color;
  const palette = paletteForScheme(scheme === "light" ? "light" : "dark");
  expect(textColor("Since posted +23.45%")).toBe(palette.verified);
  expect(textColor("24h -4.67%")).toBe(palette.tampered);
  expect(tree.root.findByType(Polyline).props.points.split(" ")).toHaveLength(token.token.spark.length);
  expect(Image.getCachePathAsync).toHaveBeenCalledWith(token.token.imageUrl);
  expect(tree.root.findByType(Image).props).toMatchObject({ source: { uri: "file:///cache/jupiter.png" }, cachePolicy: "memory-disk" });
  expect(tree.root.findAllByProps({ testID: "set-price-alert" }).length).toBeGreaterThan(0);
  await act(async () => tree.root.findAllByProps({ testID: "open-token-card" })[0].props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: snapshot.address, roomId: mockRoom, parentId: signed.id } });
  await act(async () => tree.root.findAllByProps({ testID: "open-token-card-safety" })[0].props.onPress());
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/token/[address]",
    params: { address: snapshot.address, section: "safety", roomId: mockRoom, parentId: signed.id } });
});

it("shows the posted quote offline and computes the move when a live price returns", async () => {
  const fake = fakeMarket();
  fake.prices.mockResolvedValueOnce({ ...prices, prices: [] });
  fake.safety.mockResolvedValue({ ...safety, address: snapshot.address, verdict: "unknown" });
  fake.token.mockResolvedValue({ ...token, token: { ...token.token, spark: [], topPool: null } });
  await openRoom([card(snapshot.address)]);
  await showRows([0]);
  const labels = () => tree.root.findAllByType(Text).map((n) => n.props.children);
  await until(() => labels().includes("Price history unavailable"));
  expect(labels()).toEqual(expect.arrayContaining(["Posted price $0.00001000", "Since posted N/A", "Top pool: N/A", "Refresh market data", "Verified", "AGENT"]));
  expect(labels()).not.toContain("Safety: ok");
  fake.prices.mockResolvedValueOnce({ ...prices, prices: [{ ...prices.prices[1], priceUsd: "0.00000900" }] });
  await act(async () => tree.root.findAllByType(Text).find((n) => n.props.children === "Refresh market data")!.props.onPress());
  await until(() => labels().includes("Since posted -10.00%"));
  expect(labels()).toContain("Posted price $0.00001000");
});

it("shows the move note and its recorded chart before a live price request", async () => {
  const fake = fakeMarket();
  const signer = generateKeypair();
  const body = "JUP moved +8.4% within 15 min.";
  const signed = { ...card(snapshot.address), author: { kind: "agent" as const, did: signer.did, displayName: "Scout" },
    payload: { ...snapshot, body, snapshotPriceUsd: "0.1084", snapshotSpark: ["0.1", "0.102", "0.1084"] } };
  signed.sig = signNode(signed, signer.secretKey);
  await openRoom([signed]);
  expect(tree.root.findAllByType(Text).map((n) => n.props.children)).toEqual(expect.arrayContaining([
    body, "Price during this move", "Scout", "Verified", token.attribution.text,
  ]));
  expect(tree.root.findByType(Polyline).props.points.split(" ")).toHaveLength(3);
  expect(fake.prices).not.toHaveBeenCalled();
});

it("names a resolved caller from a matching signed room post and links to the memo", async () => {
  const anchor = history.calls[1];
  const signer = generateKeypair(), scout = generateKeypair();
  const call = { ...anchor.call, room: mockRoom, did: signer.did };
  if (!isCallPayload(call)) throw new Error("Invalid call fixture");
  const original: BondNode = { ...card(snapshot.address), type: "call", author: { did: signer.did, kind: "human", displayName: "Maya" },
    payload: { call, signature: anchor.signature, cluster: "devnet", symbol: "JUP" } };
  original.sig = signNode(original, signer.secretKey);
  const summary = "down call: +4.67% in 24h, won.";
  const body = `J6VFY…zvRa's JUP ${summary}`;
  const note: BondNode = { ...original, type: "text", author: { did: scout.did, kind: "agent", displayName: "Scout" },
    payload: { scoutEvent: "call_resolution", body, resolution: { ...anchor, hash: callHash(call), summary, symbol: "JUP" } } };
  note.sig = signNode(note, scout.secretKey);
  useBond.setState({ nodes: { [mockRoom]: [original] } });
  await act(async () => { tree = create(<MessageNode row={{ node: note, depth: 0, hiddenCount: 0 }} streaming={false}
    onReply={() => {}} onToggleCollapse={() => {}} />); });
  const labels = () => tree.root.findAllByType(Text).map((n) => n.props.children);
  expect(labels()).toEqual(expect.arrayContaining([`@Maya's JUP ${summary}`, token.attribution.text, "AGENT", "Verified"]));
  const link = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  await act(async () => tree.root.findAllByProps({ accessibilityLabel: "View call on Solana Explorer (Devnet)" })[0].props.onPress());
  expect(link).toHaveBeenCalledWith(`https://explorer.solana.com/tx/${anchor.signature}?cluster=devnet`);
  await act(async () => useBond.setState({ nodes: { [mockRoom]: [{ ...original, author: { ...original.author, displayName: "Someone else" } }] } }));
  expect(labels()).toContain(body);
});

it("reads the receipt in order and opens replies and payment by accessible name", async () => {
  const restore = setLargePhoneText();
  try {
    fakeMarket();
    const scout = generateKeypair();
    const device = useBond.getState();
    const parent: BondNode = { ...card(snapshot.address), collapsedByDefault: true,
      author: { did: scout.did, kind: "agent", displayName: "Scout" } };
    parent.sig = signNode(parent, scout.secretKey);
    const child: BondNode = { ...parent, id: "reply", parentId: parent.id, collapsedByDefault: false, lamport: 2,
      author: device.identity!, type: "text", payload: { body: "Thanks Scout" } };
    child.sig = signNode(child, device.secretKey!);
    await openRoom([parent, child]);
    await showRows([0]);
    await until(() => tree.root.findAllByType(Polyline).length > 0);
    const screen = tree.root;
    expect(byRole(screen, "header", "Crew").props.numberOfLines).toBeUndefined();
    expectTouchTarget(byRole(screen, "button", "Back"));
    expectTouchTarget(byRole(screen, "button", "Room settings"));
    const link = byRole(screen, "link", "Open JUP token details");
    expect(link.props.accessibilityValue.text).toMatch(/Live price: \$0\.00001235.*Since posted \+23\.45%.*Posted price \$0\.00001000.*Safety: caution.*Liquidity: \$3\.11M/);
    expect(byRole(screen, "textbox", "Room message").props.value).toBe("");
    expect(byRole(screen, "button", "Send message").props.accessibilityState.disabled).toBe(true);
    await activate(screen, "button", "Show 1 reply to Scout");
    await activate(screen, "button", "Reply to Mira");
    expectTouchTarget(byRole(screen, "button", "Cancel reply"));
    await activate(screen, "button", "Cancel reply");
    await activate(screen, "button", "Send USDC or split a bill");
    const sheet = screen.findByType(Modal);
    expect(byRole(sheet, "header", "Settle up")).toBeDefined();
    await activate(sheet, "button", "Split a bill");
    await activate(sheet, "button", "INR");
    expect(byRole(sheet, "button", "INR").props.accessibilityState.selected).toBe(true);
    expectTouchTarget(byRole(sheet, "button", "INR"));
    expectTouchTarget(byRole(sheet, "textbox", "Bill total (INR)"));
    expect(byRole(sheet, "textbox", "Bill total (INR)").props.value).toBe("");
    expect(byRole(sheet, "button", "Request split").props.accessibilityState.disabled).toBe(true);
    await activate(sheet, "button", "Close");
    expect(screen.findAllByType(Modal)).toHaveLength(0);
  } finally { await act(async () => restore()); }
});

it("prices 20 visible cards in one request and changes the batch when the viewport moves", async () => {
  const fake = fakeMarket();
  const mints = Array.from({ length: 20 }, (_, i) => publicKeyToSolanaAddress(new Uint8Array(32).fill(i + 1)));
  await openRoom(mints.map(card));
  expect(fake.prices).not.toHaveBeenCalled();
  await showRows(mints.map((_, i) => i));
  expect(fake.prices.mock.calls.map(([batch]) => batch)).toEqual([[...mints].sort()]);
  await showRows([0, 18, 18]);
  await showRows([18, 0]);
  expect(fake.prices.mock.calls.map(([batch]) => batch)).toEqual([[...mints].sort(), [mints[1], mints[19]].sort()]);
});

it("polls the current batch and stops querying when no cards are visible", async () => {
  const wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  jest.useFakeTimers();
  try {
    const fake = fakeMarket();
    const mints = [snapshot.address, publicKeyToSolanaAddress(new Uint8Array(32).fill(3))];
    await openRoom(mints.map(card));
    await showRows([0, 1]);
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    await showRows([1]);
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    await showRows([]);
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    const initialBatch = [...mints].sort();
    expect(fake.prices.mock.calls.map(([batch]) => batch)).toEqual([initialBatch, initialBatch, [mints[0]], [mints[0]]]);
  } finally {
    jest.useRealTimers();
    environmentManager.setIsServer(() => wasServer);
  }
});

it("updates only visible cards in a 500-node busy room", async () => {
  const fake = fakeMarket();
  const sharedMint = snapshot.address;
  const { identity, secretKey } = useBond.getState();
  const nodes = Array.from({ length: 500 }, (_, index) => {
    const slot = index % 55;
    const id = `message-${index}`;
    const mint = slot === 2 ? publicKeyToSolanaAddress(new Uint8Array(32).fill(3)) : sharedMint;
    const common = { ...card(mint, index), author: identity!, id };
    const node: BondNode = slot >= 5
      ? { ...common, type: "text", payload: { body: "Market chat" } }
      : { ...common, payload: { ...snapshot, address: mint, snapshotPriceUsd: String(index + 1) } };
    return { ...node, sig: signNode(node, secretKey!) };
  });
  const formats = jest.spyOn(marketFormat, "formatPriceUsd");
  const verifies = jest.spyOn(signing, "verifyNode");
  const started = performance.now();
  await openRoom(nodes);
  const list = tree.root.findByType(FlatList);
  const rows: RenderRow[] = list.props.data;
  const mountedCards = tree.root.findAllByProps({ testID: "open-token-card", accessibilityRole: "link" });
  expect(rows).toHaveLength(500);
  expect(rows.filter(({ node }) => node.type === "token_card")).toHaveLength(50);
  expect(list.props.inverted).toBe(true);
  expect(rows[0].node.id).toBe("message-499");
  expect(mountedCards.length).toBeGreaterThanOrEqual(5);
  expect(verifies.mock.calls.length).toBeLessThan(50);
  expect(fake.prices).not.toHaveBeenCalled();

  // Two visible receipts for the same mint and a third for a different mint.
  // The buffered rows include more receipts for the first mint.
  const visible = [0, 1, 2];
  const visiblePostedPrices = visible.map((i) => String(rows[i].node.lamport));
  const allPostedPrices = new Set(nodes.filter((node) => node.type === "token_card").map((node) => String(node.lamport)));
  const renders = () => formats.mock.calls.map(([price]) => price)
    .filter((price): price is string => typeof price === "string" && allPostedPrices.has(price)).sort();
  const renderedPrices = (price: string) => tree.root.findAllByType(Text).filter((n) => n.props.children === price).length;
  await showRows(visible);
  await until(() => renderedPrices("$0.00001235") === visible.length
    && renderedPrices("Safety: caution") === visible.length
    && tree.root.findAllByType(Polyline).length === visible.length);
  expect(fake.prices.mock.calls).toHaveLength(1);
  expect(fake.prices.mock.calls[0][0]).toHaveLength(2);
  expect(performance.now() - started).toBeLessThan(15_000);

  async function tick(priceFor: (address: string) => string) {
    formats.mockClear();
    verifies.mockClear();
    fake.prices.mockImplementationOnce(async (mints) => ({ ...prices, prices: mints.map((address) => ({
      ...prices.prices[1], address, priceUsd: priceFor(address),
    })) }));
    await act(async () => {
      await client.refetchQueries({ type: "active", predicate: ({ queryKey }) => queryKey[3] === "prices" });
    });
  }

  await tick(() => "0.5");
  await until(() => renderedPrices("$0.50") >= visible.length);
  expect(renders()).toEqual(visiblePostedPrices.sort());
  expect(verifies).not.toHaveBeenCalled();
  expect(renderedPrices("$0.50")).toBe(visible.length);

  await tick((address) => address === sharedMint ? "0.75" : "0.5");
  await until(() => renderedPrices("$0.75") >= 2);
  expect(renders()).toEqual([String(rows[0].node.lamport), String(rows[1].node.lamport)].sort());
  expect(verifies).not.toHaveBeenCalled();
  expect(fake.prices.mock.calls).toHaveLength(3);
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

it("opens safety for a pasted mint before sending the composer draft", async () => {
  fakeMarket();
  await openRoom();
  const input = tree.root.findByType(TextInput);
  await act(async () => input.props.onChangeText(snapshot.address));
  const check = tree.root.findAllByType(Text).find(({ props }) => props.children === "Check token safety");
  expect(check).toBeDefined();
  await act(async () => check!.props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: snapshot.address, section: "safety" } });
  expect(await useBond.getState().storage!.nodesForRoom(mockRoom)).toEqual([]);
  expect(input.props.value).toBe(snapshot.address);
});

it("opens an editable safety question aimed at Scout and sends it without a market quote", async () => {
  const fake = fakeMarket();
  mockSafetyMint = safety.address;
  const scout = { did: "did:bond:scout", kind: "agent", role: "agent", handle: "scout", bridgeId: "bond", displayName: "Scout", joinedAt: safety.asOf } as const;
  const other = { ...scout, did: "did:bond:agent:@coach", handle: "coach", displayName: "SCOUT", bridgeId: "external" };
  const runAgentTurn = jest.fn().mockResolvedValue(undefined);
  useBond.setState({ members: { [mockRoom]: [scout, other] }, runAgentTurn });
  await openRoom();
  const input = tree.root.findByType(TextInput);
  const draft = input.props.value;
  expect(draft).toContain(safety.address);
  expect(draft).toContain("warning signs");
  expect(tree.root.findAllByProps({ accessibilityLabel: "Mention Scout" })[0].props.accessibilityState.selected).toBe(true);
  expect(await useBond.getState().storage!.nodesForRoom(mockRoom)).toEqual([]);
  expect(runAgentTurn).not.toHaveBeenCalled();
  await act(async () => input.props.onChangeText(`${draft} Explain it simply.`));
  expect(sendButton().props.accessibilityLabel).toBe("Send message");
  await act(async () => { await sendButton().props.onPress(); });
  const [node] = await useBond.getState().storage!.nodesForRoom(mockRoom);
  expect(node).toMatchObject({ type: "text", payload: { body: `${draft} Explain it simply.`, mentions: [scout.did] } });
  expect(runAgentTurn).toHaveBeenCalledTimes(1);
  expect(runAgentTurn).toHaveBeenCalledWith(mockRoom, node.id, scout);
  expect(fake.token).not.toHaveBeenCalled();
  expect(input.props.value).toBe("");
});

it("keeps the room sync open when the top copy of the room closes", async () => {
  fakeMarket();
  const openRoomSync = jest.fn().mockResolvedValue(true);
  const closeRoomSync = jest.fn();
  useBond.setState({ openRoomSync, closeRoomSync });
  function rooms(count: number) {
    return <QueryClientProvider client={client}>{Array.from({ length: count }, (_, i) => <RoomScreen key={i} />)}</QueryClientProvider>;
  }
  await act(async () => { tree = create(rooms(2)); });
  expect(openRoomSync).toHaveBeenCalledTimes(1);
  await act(async () => tree.update(rooms(1)));
  expect(closeRoomSync).not.toHaveBeenCalled();
  await act(async () => tree.update(rooms(0)));
  expect(closeRoomSync).toHaveBeenCalledTimes(1);
  expect(closeRoomSync).toHaveBeenCalledWith(mockRoom);
});

it("keeps the reply parent and agent mention when the message carries a card", async () => {
  fakeMarket();
  const parent = await useBond.getState().postText(mockRoom, null, "Which mint?");
  const scout = { did: "did:bond:scout", kind: "agent", role: "agent", handle: "scout", displayName: "Scout", joinedAt: snapshot.snapshotAt } as const;
  const runAgentTurn = jest.fn().mockRejectedValue(new Error("Agent offline"));
  useBond.setState({ members: { [mockRoom]: [scout] }, runAgentTurn });
  await openRoom([parent]);
  await act(async () => tree.root.findAllByProps({ accessibilityLabel: "Reply to Mira" })[0].props.onPress());
  await act(async () => tree.root.findByType(TextInput).props.onChangeText(`@scout check ${snapshot.address}`));
  await until(() => !sendButton().props.disabled);
  await act(async () => { await sendButton().props.onPress(); });
  const log = await useBond.getState().storage!.nodesForRoom(mockRoom);
  expect(log).toHaveLength(2);
  expect(log[1]).toMatchObject({ type: "token_card", parentId: parent.id, payload: { mentions: [scout.did] } });
  expect(verifyNode(log[1])).toBe("verified");
  expect(runAgentTurn).toHaveBeenCalledWith(mockRoom, log[1].id, scout);
  expect(tree.root.findByType(TextInput).props.value).toBe("");
});
