import { QueryClient, QueryClientProvider, environmentManager } from "@tanstack/react-query";
import { Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import fresh from "../../../../server/test/contracts/market-new.json";
import prices from "../../../../server/test/contracts/market-prices.json";
import screener from "../../../../server/test/contracts/market-screen.json";
import search from "../../../../server/test/contracts/market-search.json";
import stocks from "../../../../server/test/contracts/market-stocks.json";
import stream from "../../../../server/test/contracts/market-stream.json";
import token from "../../../../server/test/contracts/market-token.json";
import trending from "../../../../server/test/contracts/market-trending.json";
import MarketScreen from "../../app/(tabs)/markets";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { Button } from "../../components/ui/Button";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";
import { formatPriceUsd, formatSignedPercent } from "../format";
import { readPersonalWatchlist } from "../personal-watchlist";
import { RoomWatchlist } from "../RoomWatchlist";
import { StockCard } from "../StockCard";
import { PoweredByCoingecko } from "../PoweredByCoingecko";
import { roomWatchlist } from "../room-watchlist";

const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, navigate: mockNavigate }) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);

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
let stockReply: () => Response | Promise<Response>;

beforeEach(() => {
  jest.useFakeTimers();
  environmentManager.setIsServer(() => false);
  mockPush.mockClear();
  mockNavigate.mockClear();
  requests = [];
  streamAvailable = false;
  stockReply = () => Response.json(stocks);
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
    if (path.startsWith("/market/prices?addresses=")) {
      const mints = path.split("=")[1].split(",");
      return Response.json({ ...prices, prices: prices.prices.filter(({ address }) => mints.includes(address)) });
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
    if (path === "/market/stocks") return stockReply();
    const responses = new Map<string, unknown>([
      ["/market/trending", trending], ["/market/new", fresh], ["/market/search?q=JUP", search], [`/market/token/${jup}`, token],
    ]);
    const response = responses.get(path);
    if (!response) throw new Error(`Unexpected request: ${path}`);
    return Response.json(response);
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

it("renders the watchlist and each discover view from contracts with signed changes and attribution", async () => {
  useBond.setState({ personalWatchlist: [{ address: bonk, symbol: "BONK" }] });
  await render();
  expect(text()).toContain(formatPriceUsd(prices.prices[0].priceUsd));
  expect(text()).toContain(formatSignedPercent(prices.prices[0].change24hPct));
  expect(text()).toContain(trending.pools[0].name);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(2);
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
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(2);
});

it("autocompletes a cashtag, opens the selected mint and persists its personal watch toggle", async () => {
  await render();
  await enterCashtag();
  expect(requests.filter((path) => path.startsWith("/market/search"))).toEqual(["/market/search?q=JUP"]);
  const suggestions = actions().map(({ props }) => props.accessibilityLabel).filter((label) => label.startsWith("Open Jup") || label === "Open JUP");
  expect(suggestions).toEqual(["Open JUP", "Open JupUSD", "Open JupSOL"]);
  expect(text().match(/Powered by Coingecko API/g)).toHaveLength(3);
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

it("filters stock and commodity quotes locally and signs the selected venue into one room", async () => {
  await render();
  expect(requests).not.toContain("/market/stocks");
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
  // A refresh behind the picker must not replace the quote the sender selected.
  await act(async () => {
    queryClient.setQueryData(["market", bondGatewayBaseUrl(), useBond.getState().identity?.did, "stocks"], { ...stocks, stocks: [] });
  });
  await advance(20);
  await sheetButton("Share to room");
  const posted = await storage.nodesForRoom(otherRoom.id);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ type: "stock_card", payload: { name: "Apple", referencePriceUsd: null,
    referenceUnit: "share", market: selected, asOf: stocks.asOf, attribution: stocks.attribution } });
  expect(verifyNode(posted[0])).toBe("verified");
  expect(await storage.nodesForRoom(room.id)).toEqual([]);
  expect(mockNavigate).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: otherRoom.id } });
  expect(requests.filter((path) => path !== "/market/trending")).toEqual(["/market/stocks"]);
});

it("retries failed stock reads and dates cached quotes", async () => {
  let answer!: (response: Response) => void;
  stockReply = () => new Promise((resolve) => { answer = resolve; });
  await render();
  await tap("Stocks on Solana");
  expect(tree.root.findAllByProps({ accessibilityLabel: "Loading stock quotes" }).length).toBeGreaterThan(0);
  await act(async () => answer(new Response(null, { status: 404 })));
  await advance(20);
  expect(tree.root.findAllByType(StockCard)).toHaveLength(0);
  expect(text()).toContain("Market data was not found");
  stockReply = () => Response.json({ ...stocks, stale: true });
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
