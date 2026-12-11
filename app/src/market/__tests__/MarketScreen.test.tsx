import { base58 } from "@scure/base";
import { QueryClient, QueryClientProvider, environmentManager, onlineManager } from "@tanstack/react-query";
import { AccessibilityInfo, Modal, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import { activate, byRole, setLargePhoneText } from "../../../test/accessibility";
import * as Reanimated from "react-native-reanimated";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import fresh from "../../../../server/test/contracts/market-new.json";
import prices from "../../../../server/test/contracts/market-prices.json";
import screener from "../../../../server/test/contracts/market-screen.json";
import search from "../../../../server/test/contracts/market-search.json";
import stocks from "../../../../server/test/contracts/market-stocks.json";
import stream from "../../../../server/test/contracts/market-stream.json";
import token from "../../../../server/test/contracts/market-token.json";
import skr from "../../../../server/test/contracts/market-token-skr.json";
import trending from "../../../../server/test/contracts/market-trending.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";
import MarketScreen from "../../app/(tabs)/markets";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { Button } from "../../components/ui/Button";
import { MotionPreferences } from "../../components/motion/MotionPreferences";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { requireAuth } from "../../protection/gate";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";
import { duration } from "../../theme/motion";
import { formatCompactUsd, formatMarketTime, formatPriceUsd, formatSignedPercent } from "../format";
import { MarketTokenRow, MarketTokenSkeleton } from "../MarketTokenRow";
import { readPersonalWatchlist } from "../personal-watchlist";
import { RoomWatchlist } from "../RoomWatchlist";
import { StockCard } from "../StockCard";
import { PoweredByCoingecko } from "../PoweredByCoingecko";
import { roomWatchlist } from "../room-watchlist";

const mockPush = jest.fn();
const mockNavigate = jest.fn();
let mockOffline = false;
let mockNetworkChange: (() => void) | undefined;
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, navigate: mockNavigate }) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/utils/network-state", () => ({
  isOffline: () => mockOffline,
  onNetworkChange: (listener: () => void) => {
    mockNetworkChange = listener;
    return () => { mockNetworkChange = undefined; };
  },
}));

const jup = token.token.address;
const bonk = prices.prices[0].address;
const room = { id: "crew", title: "Crew", createdAt: "" };
const otherRoom = { id: "friends", title: "Friends", createdAt: "" };
const saved = useBond.getState();
let storage: MemoryStorage;
let queryClient: QueryClient;
let tree: ReactTestRenderer;
let streamBody: ReadableStreamDefaultController<Uint8Array>;
let streamResponse: Response;
let streamSignal: AbortSignal | undefined;
let cancelled: jest.Mock;
let requests: string[];
let streamAvailable: boolean;
let gatewayReachable: boolean;
let responseOverrides: Map<string, () => Response | Promise<Response>>;
let cachedQuotes: boolean;

beforeEach(() => {
  jest.useFakeTimers();
  environmentManager.setIsServer(() => false);
  onlineManager.setOnline(true);
  mockPush.mockClear();
  mockNavigate.mockClear();
  mockOffline = false;
  requests = [];
  streamAvailable = false;
  gatewayReachable = true;
  responseOverrides = new Map();
  cachedQuotes = false;
  cancelled = jest.fn();
  storage = new MemoryStorage();
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const { did, secretKey } = generateKeypair();
  useBond.setState({
    identity: { did, displayName: "Trader", kind: "human" }, secretKey, storage,
    rooms: [room, otherRoom], personalWatchlist: [], nodes: {}, openRoomSync: async () => false,
  });
  setFetchImpl(async (url, init) => {
    const path = url.slice(bondGatewayBaseUrl().length);
    if (!gatewayReachable) throw new TypeError("Network request failed");
    if (path === "/session/challenge") return Response.json({ challenge: "market-ui-test" });
    if (path === "/session") return Response.json({ token: "test-session", expiresAt: Date.now() + 3_600_000 });
    if (init?.headers?.authorization !== "Bearer test-session") throw new Error(`Missing a Bond session for ${path}`);
    requests.push(path);
    const override = responseOverrides.get(path);
    if (override) return override();
    if (path.startsWith("/market/prices?addresses=")) {
      const mints = path.split("=")[1].split(",");
      return Response.json({ ...prices, stale: cachedQuotes, prices: prices.prices.filter(({ address }) => mints.includes(address)) });
    }
    if (path.startsWith("/market/stream?addresses=")) {
      if (!streamAvailable) return new Response(null, { status: 503 });
      const body = new ReadableStream<Uint8Array>({
        start(controller) { streamBody = controller; },
        cancel: cancelled,
      });
      streamResponse = { ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }), body } as Response;
      streamSignal = init?.signal;
      return streamResponse;
    }
    if (path.startsWith("/market/screen?preset=")) return Response.json({ ...screener, preset: path.split("=")[1] });
    const responses = new Map<string, object>([
      ["/market/trending", trending], ["/market/new", fresh], ["/market/search?q=JUP", search], [`/market/token/${jup}`, token],
      ["/market/stocks", stocks],
      [`/market/token/${skr.token.address}`, skr],
    ]);
    const response = responses.get(path);
    if (!response) throw new Error(`Unexpected request: ${path}`);
    return Response.json({ ...response, stale: cachedQuotes });
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  queryClient.clear();
  setFetchImpl(null);
  invalidateSession();
  useBond.setState(saved);
  environmentManager.setIsServer(() => typeof window === "undefined");
  onlineManager.setOnline(true);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function render(screen = <MarketScreen />) {
  await act(async () => { tree = create(<QueryClientProvider client={queryClient}><MotionPreferences>{screen}</MotionPreferences></QueryClientProvider>); });
  await advance(20);
}

async function advance(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

function text() {
  return tree.root.findAllByType(Text).flatMap(({ props }) => props.children).join(" ");
}

function actions(root = tree.root) {
  return root.findAll(({ props }) => typeof props.onPress === "function" && typeof props.accessibilityLabel === "string");
}

function pressable(label: string) {
  const button = actions().find(({ props }) => props.accessibilityLabel === label);
  if (!button) throw new Error(`Missing control: ${label}`);
  return button;
}

function holdResponse(path: string) {
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { respond = resolve; });
  responseOverrides.set(path, () => pending);
  return respond;
}

function rowSizes(row: ReactTestInstance, skeleton: boolean) {
  const [outer, ...views] = row.findAllByType(View);
  const [open, ...buttons] = actions(row);
  const frame = StyleSheet.flatten(outer.props.style);
  const body = StyleSheet.flatten((skeleton ? views[0] : open).props.style);
  const actionStyles = (skeleton ? views.slice(-4).filter((_, i) => i % 2 === 0) : buttons)
    .map(({ props }) => StyleSheet.flatten(props.style));
  return {
    frame: [frame.minHeight, frame.borderBottomWidth],
    body: [body.paddingVertical, body.gap],
    lineHeights: row.findAllByType(Text).map(({ props }) => StyleSheet.flatten(props.style).lineHeight),
    actions: actionStyles.map(({ width, minHeight }) => [width, minHeight]),
  };
}

async function tap(label: string) {
  await act(async () => { pressable(label).props.onPress(); });
  await advance(20);
}

async function sheetButton(title: string) {
  const button = tree.root.findAllByType(Button).find(({ props }) => props.title === title);
  expect(button?.props.disabled).toBe(false);
  await act(async () => { button?.props.onPress(); });
  await advance(20);
}

async function enterCashtag() {
  const input = tree.root.findByType(TextInput);
  await act(async () => { input.props.onChangeText("$JU"); });
  await advance(100);
  await act(async () => { input.props.onChangeText("$JUP"); });
  await advance(300);
  const query = queryClient.getQueryCache().find({ queryKey: ["market", bondGatewayBaseUrl(), useBond.getState().identity?.did, "search", "JUP"] });
  await act(async () => { await query?.promise; });
  await advance(1);
}

it("shows the SKR quote with four Coingecko stats and opens the SKR mint", async () => {
  await render();
  expect(requests).toContain(`/market/token/${skr.token.address}`);
  expect(text()).toContain("SKR");
  expect(text()).toContain(formatPriceUsd(skr.token.priceUsd));
  expect(text()).toContain(formatSignedPercent(skr.token.change24hPct));
  expect(text()).toContain(skr.token.holderCount.toLocaleString());
  expect(text()).toContain(formatCompactUsd(skr.token.liquidityUsd));
  expect(text()).toContain(`As of ${formatMarketTime(skr.asOf)}`);
  const details = tree.root.findAllByType(Button).find(({ props }) => props.title === "View SKR details");
  expect(details).toBeDefined();
  await act(async () => { details!.props.onPress(); });
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: skr.token.address } });
});

it("renders the watchlist and each discover view from contracts with signed changes and attribution", async () => {
  const newPoolsAt = "2026-12-11T13:42:07.000Z";
  responseOverrides.set("/market/new", () => Response.json({ ...fresh, asOf: newPoolsAt }));
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  expect(text()).toContain(formatPriceUsd(prices.prices[0].priceUsd));
  expect(text()).toContain(formatSignedPercent(prices.prices[0].change24hPct));
  expect(text()).toContain(`24h change as of ${formatMarketTime(prices.asOf)}`);
  expect(text()).toContain(trending.pools[0].name);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(3);
  expect(requests).toContain(`/market/stream?addresses=${bonk}`);
  await tap("New pools");
  expect(text()).toContain(fresh.pools[0].name);
  expect(text()).toContain(`As of ${formatMarketTime(newPoolsAt)}`);
  await tap("Screener");
  await tap("Fresh with liquidity");
  await tap("High volume");
  expect(requests.filter((path) => path.startsWith("/market/screen"))).toEqual([
    "/market/screen?preset=liquid_movers", "/market/screen?preset=fresh_but_liquid", "/market/screen?preset=big_volume",
  ]);
  expect(text()).toContain(screener.pools[0].name);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(3);
});

it("reserves the same row sizes in the watchlist skeleton and the loaded quote", async () => {
  const pricePath = `/market/prices?addresses=${bonk}`;
  const respond = holdResponse(pricePath);
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  const skeleton = tree.root.findByType(MarketTokenSkeleton);
  const loadingView = skeleton.findAllByType(View)[0];
  expect(loadingView.props.accessibilityLabel).toBe("Loading market quotes");
  expect(loadingView.props.accessibilityState).toEqual({ busy: true });
  expect(actions().some(({ props }) => props.accessibilityLabel === "Remove BONK from your watchlist")).toBe(false);
  const loadingSizes = rowSizes(skeleton, true);
  expect(loadingSizes).toMatchInlineSnapshot(`
{
  "actions": [
    [
      44,
      44,
    ],
    [
      44,
      44,
    ],
  ],
  "body": [
    8,
    8,
  ],
  "frame": [
    56,
    1,
  ],
  "lineHeights": [
    20,
    17,
    18,
    17,
    17,
  ],
}
`);
  respond(Response.json({ ...prices, prices: [prices.prices[0]] }));
  await advance(20);
  expect(tree.root.findAllByType(MarketTokenSkeleton)).toHaveLength(0);
  const row = tree.root.findAllByType(MarketTokenRow).find(({ props }) => props.token.address === bonk && !props.token.poolName);
  expect(row).toBeDefined();
  expect(rowSizes(row!, false)).toEqual(loadingSizes);
  const [, , price, time, change] = row!.findAllByType(Text);
  expect(StyleSheet.flatten(price.props.style).fontVariant).toEqual(["tabular-nums"]);
  expect(time.props.children).toBe(formatMarketTime(prices.asOf));
  expect(StyleSheet.flatten(change.props.style).fontVariant).toEqual(["tabular-nums"]);
  expect(pressable("Open BONK").props.accessibilityValue.text).toContain(formatPriceUsd(prices.prices[0].priceUsd));
});

it("gives the empty watchlist, search and Discover a next action", async () => {
  responseOverrides.set("/market/trending", () => Response.json({ ...trending, pools: [] }));
  responseOverrides.set("/market/search?q=JUP", () => Response.json({ ...search, results: [] }));
  await render();
  await enterCashtag();
  expect(text()).toContain("Star a token from search or Discover to watch it here.");
  expect(text()).toContain("No pools to show. Try another list.");
  expect(text()).toContain("No tokens match. Try a different symbol or paste a mint.");
  expect(tree.root.findAllByType(MarketTokenSkeleton)).toHaveLength(0);
});

it("navigates Market and the share sheet by accessible role at 200 percent", async () => {
  const restore = setLargePhoneText();
  try {
    useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
    await render();
    const screen = tree.root;
    expect(byRole(screen, "header", "Market")).toBeDefined();
    expect(byRole(screen, "search", "Search Solana tokens").props.editable).not.toBe(false);
    const open = byRole(screen, "button", "Open BONK");
    expect(StyleSheet.flatten(open.props.style).flexDirection).toBe("column");
    expect(open.props.accessibilityValue.text).toContain(formatSignedPercent(prices.prices[0].change24hPct));
    for (const item of open.findAllByType(Text)) {
      expect(item.props.numberOfLines).toBeUndefined();
      expect(item.props.adjustsFontSizeToFit).not.toBe(true);
    }
    await activate(screen, "tab", "New pools");
    expect(byRole(screen, "tab", "New pools").props.accessibilityState.selected).toBe(true);
    const before = requests.filter((path) => path === "/market/new").length;
    await activate(screen, "button", "Refresh market quotes");
    await advance(20);
    expect(requests.filter((path) => path === "/market/new").length).toBeGreaterThan(before);
    await activate(screen, "button", "Share BONK");
    const sheet = screen.findByType(Modal);
    expect(byRole(sheet, "header", "Share BONK")).toBeDefined();
    expect(byRole(sheet, "button", "Share to room").props.accessibilityState.disabled).toBe(true);
    await activate(sheet, "radio", "Friends");
    expect(byRole(sheet, "radio", "Friends").props.accessibilityState.checked).toBe(true);
    expect(byRole(sheet, "button", "Share to room").props.accessibilityState.disabled).toBe(false);
    await activate(sheet, "button", "Close");
    expect(screen.findAllByType(Modal)).toHaveLength(0);
  } finally { await act(async () => restore()); }
});

it("distinguishes a service error from a connection failure and retries that section", async () => {
  responseOverrides.set("/market/trending", () => new Response(null, { status: 429 }));
  await render();
  expect(text()).toContain("Could not load market data");
  expect(text()).toContain("Market data is rate limited. Try again shortly.");
  expect(text()).not.toContain("Market connection unavailable");
  expect(text()).not.toContain("No pools to show.");
  responseOverrides.delete("/market/trending");
  await tap("Retry Discover");
  expect(text()).toContain(trending.pools[0].name);
  expect(text()).not.toContain("Could not load market data");
});

it("keeps saved tokens accessible when the first connection fails and recovers on retry", async () => {
  gatewayReachable = false;
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  await advance(2_000);
  expect(text()).toContain("Market connection unavailable");
  expect(text()).toContain("Check your connection then try again.");
  expect(text()).not.toContain("Showing the last available quotes.");
  expect(pressable("Open BONK")).toBeDefined();
  expect(requests).toEqual([]);
  gatewayReachable = true;
  await tap("Retry watchlist quotes");
  await tap("Retry Discover");
  expect(text()).not.toContain("Market connection unavailable");
  expect(text()).toContain(formatPriceUsd(prices.prices[0].priceUsd));
  expect(text()).toContain(trending.pools[0].name);
});

it("shows the offline state immediately for a paused query and resumes when connected", async () => {
  onlineManager.setOnline(false);
  await render();
  expect(text()).toContain("Market connection unavailable");
  expect(tree.root.findAllByType(MarketTokenSkeleton)).toHaveLength(0);
  expect(requests).toEqual([]);
  expect(byRole(tree.root, "button", "Refresh market quotes").props.accessibilityState.disabled).toBe(true);
  await act(async () => tree.root.findByType(RefreshControl).props.onRefresh());
  expect(tree.root.findByType(RefreshControl).props.refreshing).toBe(false);
  await act(async () => onlineManager.setOnline(true));
  await advance(20);
  expect(byRole(tree.root, "button", "Refresh market quotes").props.accessibilityState.disabled).toBe(false);
  expect(text()).toContain(trending.pools[0].name);
  expect(text()).not.toContain("Market connection unavailable");
});

it("refreshes only active queries, keeps rows visible and joins repeat pulls", async () => {
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  await tap("New pools");
  await enterCashtag();
  const respond = holdResponse("/market/new");
  const skrPath = `/market/token/${skr.token.address}`;
  responseOverrides.set(skrPath, () => Response.json({ ...skr, token: { ...skr.token, priceUsd: "0.0105" } }));
  const firstRefresh = requests.length;
  await act(async () => {
    const { onRefresh } = tree.root.findByType(RefreshControl).props;
    onRefresh();
    onRefresh();
  });
  await advance(20);
  expect(requests.slice(firstRefresh).sort()).toEqual([
    "/market/new", `/market/prices?addresses=${bonk}`, "/market/search?q=JUP", skrPath,
  ]);
  expect(tree.root.findByType(RefreshControl).props.refreshing).toBe(true);
  expect(text()).toContain(fresh.pools[0].name);
  expect(text()).toContain(formatPriceUsd("0.0105"));
  expect(tree.root.findAllByType(MarketTokenSkeleton)).toHaveLength(0);

  const updated = { ...fresh, pools: [{ ...fresh.pools[0], name: "Refreshed pool" }] };
  respond(Response.json(updated));
  await advance(20);
  expect(text()).toContain("Refreshed pool");
  expect(tree.root.findByType(RefreshControl).props.refreshing).toBe(false);
});

it("keeps cached quotes and labels them after a connection drops", async () => {
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  gatewayReachable = false;
  await act(async () => tree.root.findByType(RefreshControl).props.onRefresh());
  await advance(2_000);
  expect(text()).toContain("Market connection unavailable");
  expect(text()).toContain("Showing the last available quotes.");
  expect(text()).toContain(formatPriceUsd(prices.prices[0].priceUsd));
  expect(text()).toContain(trending.pools[0].name);
  expect(tree.root.findByType(RefreshControl).props.refreshing).toBe(false);
});

it("windows long Discover lists instead of mounting every token row", async () => {
  const pools = Array.from({ length: 20 }, (_, index) => ({
    ...trending.pools[0],
    address: base58.encode(new Uint8Array(32).fill(index + 1)),
    name: `Pool ${index + 1}`,
  }));
  responseOverrides.set("/market/trending", () => Response.json({ ...trending, pools }));
  await render();
  const list = tree.root.findByType(SectionList);
  expect(list.props.sections.find(({ key }: { key: string }) => key === "discover").data).toHaveLength(pools.length);
  expect(text()).toContain(pools[0].name);
  expect(text()).not.toContain(pools.at(-1)?.name);
  expect(tree.root.findAllByType(MarketTokenRow).length).toBeLessThan(pools.length);
});

it("shows original cache times with the watchlist and discovery quotes", async () => {
  cachedQuotes = true;
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  expect(text()).toContain(formatPriceUsd(prices.prices[0].priceUsd));
  expect(text()).toContain(`Cached as of ${formatMarketTime(prices.asOf)}`);
  expect(text()).toContain(trending.pools[0].name);
  expect(text()).toContain(`Cached as of ${formatMarketTime(trending.asOf)}`);
});

it("backs off a transient GET and keeps its last values when a refresh is rate limited", async () => {
  responseOverrides.set("/market/trending", () => new Response(null, { status: 502 }));
  await render();
  await advance(500);
  const attempts = () => requests.filter((path) => path === "/market/trending");
  expect(attempts()).toHaveLength(1);
  responseOverrides.delete("/market/trending");
  await advance(1_000);
  expect(attempts()).toHaveLength(2);
  expect(text()).toContain(trending.pools[0].name);
  responseOverrides.set("/market/trending", () => new Response(null, { status: 429 }));
  await act(async () => { void queryClient.invalidateQueries({ queryKey: ["market", bondGatewayBaseUrl(), useBond.getState().identity?.did, "trending"] }); });
  await advance(2_000);
  expect(attempts()).toHaveLength(3);
  expect(text()).toContain("Market data is rate limited");
  expect(text()).toContain(`Cached as of ${formatMarketTime(trending.asOf)}`);
  expect(text()).toContain(trending.pools[0].name);
});

it("autocompletes a cashtag, opens the selected mint and persists its personal watch toggle", async () => {
  const searchAt = "2026-12-11T13:37:02.000Z";
  responseOverrides.set("/market/search?q=JUP", () => Response.json({ ...search, asOf: searchAt }));
  await render();
  await enterCashtag();
  expect(requests.filter((path) => path.startsWith("/market/search"))).toEqual(["/market/search?q=JUP"]);
  const suggestions = actions().map(({ props }) => props.accessibilityLabel).filter((label) => label.startsWith("Open Jup") || label === "Open JUP");
  expect(suggestions).toEqual(["Open JUP", "Open JupUSD", "Open JupSOL"]);
  expect(text()).toContain(`As of ${formatMarketTime(searchAt)}`);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(4);
  await tap("Open JUP");
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: jup } });
  await tap("Add JUP to your watchlist");
  expect(await readPersonalWatchlist(storage)).toEqual([{ address: jup, symbol: "JUP" }]);
  expect(await storage.nodesForRoom(room.id)).toEqual([]);
  await tap("Remove JUP from your watchlist");
  expect(await readPersonalWatchlist(storage)).toEqual([]);
});

it("shares a fresh signed token card to the chosen room and keeps watchlist additions separate", async () => {
  await render();
  await enterCashtag();
  await tap("Share JUP");
  await tap(otherRoom.title);
  await sheetButton("Share to room");
  const [card] = await storage.nodesForRoom(otherRoom.id);
  expect(card.type).toBe("token_card");
  expect(card.payload).toMatchObject({ address: jup, snapshotPriceUsd: token.token.priceUsd, snapshotAt: token.asOf });
  expect(verifyNode(card)).toBe("verified");
  expect(mockNavigate).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: otherRoom.id } });
  expect(await storage.nodesForRoom(room.id)).toEqual([]);

  await tap("Share JUP");
  await tap(room.title);
  await sheetButton("Add to room watchlist");
  const [added] = await storage.nodesForRoom(room.id);
  expect(added.type).toBe("watch");
  expect(verifyNode(added)).toBe("verified");
  expect(added.payload).toEqual({ action: "add", address: jup, symbol: "JUP" });
  expect(await readPersonalWatchlist(storage)).toEqual([]);
});

it("renders the shared watchlist and signs removal from it", async () => {
  await useBond.getState().postWatch(room.id, { action: "add", address: jup, symbol: "JUP" });
  function RoomHeader() {
    const nodes = useBond((s) => s.nodes[room.id]);
    return <RoomWatchlist roomId={room.id} nodes={nodes} />;
  }
  await render(<RoomHeader />);
  expect(text()).toContain("Room watchlist (1)");
  expectSingleMarketCredit(tree.root.findByType(RoomWatchlist));
  await tap("Remove JUP from the room watchlist");
  const nodes = await storage.nodesForRoom(room.id);
  expect(nodes[1].payload).toEqual({ action: "remove", address: jup });
  expect(verifyNode(nodes[1])).toBe("verified");
  expect(roomWatchlist(room.id, nodes)).toEqual([]);
  expect(text()).toContain("Use Share in Market to add a token here.");
});

it("flashes live price changes according to the current reduce-motion setting", async () => {
  const timing = jest.spyOn(Reanimated, "withTiming");
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  let notifyMotion: ((enabled: boolean) => void) | undefined;
  const removeListener = jest.fn(() => { notifyMotion = undefined; });
  jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation((name, callback) => {
    expect(name).toBe("reduceMotionChanged");
    notifyMotion = callback as (enabled: boolean) => void;
    return { remove: removeListener };
  });
  const flashes = () => timing.mock.calls.filter(([, config]) => config?.duration === duration.slow && config?.reduceMotion === Reanimated.ReduceMotion.Never);
  streamAvailable = true;
  useBond.setState({ personalWatchlist: [{ address: jup, symbol: "JUP" }] });
  await render();
  expect(flashes()).toHaveLength(0);
  const watchRow = () => tree.root.findAllByType(MarketTokenRow).find(({ props }) => props.token.address === jup && !props.token.poolName);

  async function publish(priceUsd: string, minute: number) {
    const at = new Date(Date.parse(stream.at) + minute * 60_000).toISOString();
    streamBody.enqueue(new TextEncoder().encode(`event: price\ndata: ${JSON.stringify({ ...stream, priceUsd, at })}\n\n`));
    await advance(20);
    expect(text()).toContain(formatPriceUsd(priceUsd));
  }

  await publish("0.45", 1);
  expect(flashes()).toHaveLength(1);
  await publish("0.4500", 2);
  expect(flashes()).toHaveLength(1);
  expect(notifyMotion).toBeDefined();
  await act(async () => notifyMotion?.(true));
  expect(watchRow()?.props.reducedMotion).toBe(true);
  await publish("0.46", 3);
  expect(flashes()).toHaveLength(1);
  await act(async () => notifyMotion?.(false));
  expect(flashes()).toHaveLength(1);
  await publish("0.44", 4);
  expect(flashes()).toHaveLength(2);
  await act(async () => tree.unmount());
  expect(removeListener).toHaveBeenCalledTimes(1);
});

it("filters stock and commodity quotes locally and signs the selected venue into one room", async () => {
  await render();
  expect(requests).not.toContain("/market/stocks");
  const beforeStocks = requests.length;
  await tap("Stocks on Solana");
  const cards = () => tree.root.findAllByType(StockCard);
  expect(cards()).toHaveLength(2);
  for (const card of cards()) expect(card.findAllByType(PoweredByCoingecko)).toHaveLength(1);
  expect(text()).toContain("Gold (XAU)");
  expect(text()).toContain("Reference / troy ounce");
  expect(text()).toContain("Premium or discount unavailable");
  expect(text()).not.toContain("0.00%");

  await tap("Show 5 more Apple quotes");
  expect(cards()).toHaveLength(7);
  await tap("Show fewer Apple quotes");
  expect(cards()).toHaveLength(2);
  const input = tree.root.findAllByType(TextInput).find((field) => field.props.accessibilityLabel === "Search stocks and commodities")!;
  await act(async () => input.props.onChangeText("no matching ticker"));
  expect(cards()).toHaveLength(0);
  expect(text()).toContain("Try another name or ticker.");
  await act(async () => input.props.onChangeText("  $AaPLx   metEora "));
  expect(cards()).toHaveLength(1);
  expect(text()).not.toContain("Gold (XAU)");
  const selected = stocks.stocks[0].markets.find((market) => market.dex === "meteora")!;
  await tap(`Share Apple at ${formatPriceUsd(selected.priceUsd)} on ${selected.dexName}`);
  await tap(otherRoom.title);
  expect(requests.slice(beforeStocks)).toEqual(["/market/stocks"]);
  // A refresh behind the picker must not replace the quote the sender selected.
  const beforeRefresh = requests.length;
  responseOverrides.set("/market/stocks", () => Response.json({ ...stocks, stocks: [] }));
  await act(async () => tree.root.findByType(RefreshControl).props.onRefresh());
  await advance(20);
  expect(cards()).toHaveLength(0);
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, trigger: "unlockKey", method: "pin", outcome: "cancelled" });
  await sheetButton("Share to room");
  expect(await storage.nodesForRoom(otherRoom.id)).toEqual([]);
  expect(mockNavigate).not.toHaveBeenCalled();
  await sheetButton("Share to room");
  const posted = await storage.nodesForRoom(otherRoom.id);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ type: "stock_card", payload: { name: "Apple", referencePriceUsd: null,
    referenceUnit: "share", market: selected, asOf: stocks.asOf, attribution: stocks.attribution } });
  expect(verifyNode(posted[0])).toBe("verified");
  expect(await storage.nodesForRoom(room.id)).toEqual([]);
  expect(mockNavigate).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: otherRoom.id } });
  expect(requests.slice(beforeRefresh).sort()).toEqual(["/market/stocks", `/market/token/${skr.token.address}`]);
});

it("retries failed stock reads and dates cached quotes", async () => {
  const answer = holdResponse("/market/stocks");
  await render();
  await tap("Stocks on Solana");
  expect(tree.root.findAllByProps({ accessibilityLabel: "Loading stock quotes" }).length).toBeGreaterThan(0);
  await act(async () => answer(new Response(null, { status: 404 })));
  await advance(20);
  expect(tree.root.findAllByType(StockCard)).toHaveLength(0);
  expect(text()).toContain("Market data was not found");
  responseOverrides.set("/market/stocks", () => Response.json({ ...stocks, stale: true }));
  const retry = tree.root.findAllByType(Button).find((button) => button.props.title === "Retry stock quotes")!;
  await act(async () => retry.props.onPress());
  await advance(20);
  expect(text()).toContain("Cached quote as of 2026-12-11 12:30:00 UTC");
  expect(tree.root.findAllByType(StockCard)).toHaveLength(2);
});

it("shows live stream prices, polls on disconnect and aborts a retried connection on exit", async () => {
  streamAvailable = true;
  useBond.setState({ personalWatchlist: [{ address: jup, symbol: "JUP" }] });
  await render();
  const path = `/market/prices?addresses=${jup}`;
  const liveUsd = "0.45";
  const at = new Date(Date.parse(stream.at) + 60_000).toISOString();
  expect(text()).toContain(formatPriceUsd(stream.priceUsd));
  streamBody.enqueue(new TextEncoder().encode(`event: price\ndata: ${JSON.stringify({ ...stream, priceUsd: liveUsd, at })}\n\n`));
  await advance(20);
  expect(text()).toContain(formatPriceUsd(liveUsd));
  expect(pressable("Open JUP").props.accessibilityValue.text).toContain(`price as of ${formatMarketTime(at)}`);
  expect(text()).toContain(`24h change as of ${formatMarketTime(prices.asOf)}`);
  await advance(16_000);
  expect(requests.filter((request) => request === path)).toHaveLength(1);
  streamBody.close();
  await advance(20);
  await advance(16_000);
  expect(requests.filter((request) => request === path)).toHaveLength(2);
  await advance(16_000);
  expect(requests.filter((request) => request === `/market/stream?addresses=${jup}`)).toHaveLength(2);
  expect(streamResponse.body?.locked).toBe(true);
  await act(async () => tree.unmount());
  expect(streamSignal?.aborted).toBe(true);
  await advance(1);
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(streamResponse.body?.locked).toBe(false);
});

it("keeps each streamed price and its timestamp until that token gets a new quote after reconnecting", async () => {
  streamAvailable = true;
  useBond.setState({ personalWatchlist: [{ address: jup, symbol: "JUP" }, { address: bonk, symbol: "BONK" }] });
  await render();
  const previousBonk = { address: bonk, priceUsd: "0.42", at: "2026-12-11T12:31:00.000Z" };
  const cachedBonkTime = `Cached as of ${formatMarketTime(previousBonk.at)}`;
  function tick(quote: typeof stream) {
    streamBody.enqueue(new TextEncoder().encode(`event: price\ndata: ${JSON.stringify(quote)}\n\n`));
  }
  tick(stream);
  tick(previousBonk);
  await advance(20);
  expect(text()).toContain(formatPriceUsd(previousBonk.priceUsd));
  expect(text()).not.toContain(cachedBonkTime);

  const previousStream = streamSignal;
  const readsBeforeOffline = requests.length;
  mockOffline = true;
  await act(async () => mockNetworkChange?.());
  await advance(16_000);
  expect(previousStream?.aborted).toBe(true);
  expect(requests).toHaveLength(readsBeforeOffline);
  expect(text()).toContain(cachedBonkTime);

  mockOffline = false;
  await act(async () => mockNetworkChange?.());
  await advance(20);
  expect(streamSignal).not.toBe(previousStream);
  tick({ ...stream, priceUsd: "0.45", at: "2026-12-11T12:32:00.000Z" });
  await advance(20);
  expect(text()).toContain(formatPriceUsd("0.45"));
  expect(text()).toContain(formatPriceUsd(previousBonk.priceUsd));
  expect(text()).toContain(cachedBonkTime);

  tick({ ...previousBonk, priceUsd: "0.41", at: stream.at });
  await advance(20);
  expect(text()).toContain(formatPriceUsd(previousBonk.priceUsd));
  expect(text()).toContain(cachedBonkTime);

  tick({ ...previousBonk, priceUsd: "0.43", at: "2026-12-11T12:33:00.000Z" });
  await advance(20);
  expect(text()).toContain(formatPriceUsd("0.43"));
  expect(text()).not.toContain(cachedBonkTime);
});
