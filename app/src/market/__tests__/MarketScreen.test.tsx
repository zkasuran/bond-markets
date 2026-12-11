import { QueryClient, QueryClientProvider, environmentManager } from "@tanstack/react-query";
import { Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import fresh from "../../../../server/test/contracts/market-new.json";
import prices from "../../../../server/test/contracts/market-prices.json";
import screener from "../../../../server/test/contracts/market-screen.json";
import search from "../../../../server/test/contracts/market-search.json";
import stream from "../../../../server/test/contracts/market-stream.json";
import token from "../../../../server/test/contracts/market-token.json";
import skr from "../../../../server/test/contracts/market-token-skr.json";
import trending from "../../../../server/test/contracts/market-trending.json";
import MarketScreen from "../../app/(tabs)/markets";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { Button } from "../../components/ui/Button";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";
import { formatCompactUsd, formatMarketTime, formatPriceUsd, formatSignedPercent } from "../format";
import { readPersonalWatchlist } from "../personal-watchlist";
import { RoomWatchlist } from "../RoomWatchlist";
import { roomWatchlist } from "../room-watchlist";

const mockPush = jest.fn();
const mockNavigate = jest.fn();
let mockOffline = false;
let mockNetworkChange: (() => void) | undefined;
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, navigate: mockNavigate }) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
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
let cachedQuotes: boolean;
let trendingFailure: number | undefined;

beforeEach(() => {
  jest.useFakeTimers();
  environmentManager.setIsServer(() => false);
  mockPush.mockClear();
  mockNavigate.mockClear();
  mockOffline = false;
  requests = [];
  streamAvailable = false;
  cachedQuotes = false;
  trendingFailure = undefined;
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
    if (path === "/session/challenge") return Response.json({ challenge: "market-ui-test" });
    if (path === "/session") return Response.json({ token: "test-session", expiresAt: Date.now() + 3_600_000 });
    if (init?.headers?.authorization !== "Bearer test-session") throw new Error(`Missing a Bond session for ${path}`);
    requests.push(path);
    if (path === "/market/trending" && trendingFailure) return Response.json({ error: "upstream" }, { status: trendingFailure });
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
  jest.useRealTimers();
});

async function render(screen = <MarketScreen />) {
  await act(async () => { tree = create(<QueryClientProvider client={queryClient}>{screen}</QueryClientProvider>); });
  await advance(20);
}

async function advance(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

function text() {
  return tree.root.findAllByType(Text).flatMap(({ props }) => props.children).join(" ");
}

function actions() {
  return tree.root.findAll(({ props }) => typeof props.onPress === "function" && typeof props.accessibilityLabel === "string");
}

function pressable(label: string) {
  const button = actions().find(({ props }) => props.accessibilityLabel === label);
  if (!button) throw new Error(`Missing control: ${label}`);
  return button;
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
  const details = tree.root.findAllByType(Button).find(({ props }) => props.title === "View SKR details");
  expect(details).toBeDefined();
  await act(async () => { details!.props.onPress(); });
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: skr.token.address } });
});

it("renders the watchlist and each discover view from contracts with signed changes and attribution", async () => {
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  expect(text()).toContain(formatPriceUsd(prices.prices[0].priceUsd));
  expect(text()).toContain(formatSignedPercent(prices.prices[0].change24hPct));
  expect(text()).toContain(trending.pools[0].name);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(3);
  expect(requests).toContain(`/market/stream?addresses=${bonk}`);
  await tap("New pools");
  expect(text()).toContain(fresh.pools[0].name);
  await tap("Screener");
  await tap("Fresh with liquidity");
  await tap("High volume");
  expect(requests.filter((path) => path.startsWith("/market/screen"))).toEqual([
    "/market/screen?preset=liquid_movers", "/market/screen?preset=fresh_but_liquid", "/market/screen?preset=big_volume",
  ]);
  expect(text()).toContain(screener.pools[0].name);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(3);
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
  trendingFailure = 502;
  await render();
  await advance(500);
  const attempts = () => requests.filter((path) => path === "/market/trending");
  expect(attempts()).toHaveLength(1);
  trendingFailure = undefined;
  await advance(1_000);
  expect(attempts()).toHaveLength(2);
  expect(text()).toContain(trending.pools[0].name);
  trendingFailure = 429;
  await act(async () => { void queryClient.invalidateQueries({ queryKey: ["market", bondGatewayBaseUrl(), useBond.getState().identity?.did, "trending"] }); });
  await advance(2_000);
  expect(attempts()).toHaveLength(3);
  expect(text()).toContain("Market data is rate limited");
  expect(text()).toContain(`Cached as of ${formatMarketTime(trending.asOf)}`);
  expect(text()).toContain(trending.pools[0].name);
});

it("autocompletes a cashtag, opens the selected mint and persists its personal watch toggle", async () => {
  await render();
  await enterCashtag();
  expect(requests.filter((path) => path.startsWith("/market/search"))).toEqual(["/market/search?q=JUP"]);
  const suggestions = actions().map(({ props }) => props.accessibilityLabel).filter((label) => label.startsWith("Open Jup") || label === "Open JUP");
  expect(suggestions).toEqual(["Open JUP", "Open JupUSD", "Open JupSOL"]);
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
  expect(text()).toContain("Powered by Coingecko API");
  await tap("Remove JUP from the room watchlist");
  const nodes = await storage.nodesForRoom(room.id);
  expect(nodes[1].payload).toEqual({ action: "remove", address: jup });
  expect(verifyNode(nodes[1])).toBe("verified");
  expect(roomWatchlist(room.id, nodes)).toEqual([]);
  expect(text()).toContain("Use Share in Market to add a token here.");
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
