import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Linking, Modal, StyleSheet, Text } from "react-native";
import { activate, byRole, expectTouchTarget, setLargePhoneText } from "../../../../test/accessibility";
import { Image } from "expo-image";
import { Polyline } from "react-native-svg";
import TokenScreen from "@/app/token/[address]";
import { bondGatewayBaseUrl, setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { Card } from "@/components/ui/Card";
import { generateKeypair } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import { paletteForScheme } from "@/theme";
import ohlcv from "../../../../../server/test/contracts/market-ohlcv.json";
import safety from "../../../../../server/test/contracts/market-safety-jup.json";
import token from "../../../../../server/test/contracts/market-token.json";
import trades from "../../../../../server/test/contracts/market-trades.json";
import { expectSingleMarketCredit } from "../../../../test/market-credit";

const mint = token.token.address;
const roomId = "01KBZQPZNP0M27MAP1HP1SK9Q5";
const tokenPath = `token/${mint}`;
const chartPath = (interval: string) => `${tokenPath}/ohlcv?tf=${interval}&limit=48`;
const responses: Record<string, unknown> = {
  [tokenPath]: token,
  [chartPath("1h")]: ohlcv,
  [`${tokenPath}/safety`]: safety,
  [`${tokenPath}/trades`]: trades,
};

let mockAddress: string | string[] = mint;
let mockScheme = "light";
const mockNavigate = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockSetParams = jest.fn();
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ address: mockAddress }),
  useRouter: () => ({ navigate: mockNavigate, back: mockBack, replace: mockReplace, setParams: mockSetParams, canGoBack: () => true }),
}));
jest.mock("@/hooks/use-color-scheme", () => ({ useColorScheme: () => mockScheme }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const initial = useBond.getInitialState();
let client: QueryClient;
let storage: MemoryStorage;
let tree: ReactTestRenderer | undefined;
const openRoomSync = jest.fn(async (_roomId: string) => false);

function serve(handle?: (path: string) => Response | Promise<Response> | undefined) {
  const gateway = bondGatewayBaseUrl();
  const fetch = jest.fn(async (url: string) => {
    expect(url.startsWith(`${gateway}/`)).toBe(true);
    if (url === `${gateway}/session/challenge`) return Response.json({ challenge: "token-screen-test" });
    if (url === `${gateway}/session`) return Response.json({ token: "test-device", expiresAt: Date.now() + 3_600_000 });
    const path = url.slice(`${gateway}/market/`.length);
    return handle?.(path) ?? (path in responses ? Response.json(responses[path]) : new Response(null, { status: 404 }));
  });
  setFetchImpl(fetch);
  return fetch;
}

async function render() {
  await act(async () => { tree = create(<QueryClientProvider client={client}><TokenScreen /></QueryClientProvider>); });
}

const texts = () => tree!.root.findAllByType(Text).map((node) => node.props.children);

async function until(check: () => boolean) {
  const deadline = Date.now() + 12_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("Token screen did not reach the expected state");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}

function control(testID: string, event = "onPress") {
  const node = tree!.root.findAllByProps({ testID }).find((item) => typeof item.props[event] === "function");
  if (!node) throw new Error(`No ${event} handler for ${testID}`);
  return node;
}

beforeEach(() => {
  mockAddress = mint;
  mockScheme = "light";
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  storage = new MemoryStorage();
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, storage, secretKey, identity: { did, kind: "human", displayName: "Mira" },
    rooms: [{ id: roomId, title: "Crew", createdAt: token.asOf }], openRoomSync });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  client.clear();
  invalidateSession();
  setFetchImpl(null);
  useBond.setState(initial, true);
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

it("shows skeletons while the four market reads are in flight", async () => {
  const pending = Promise.withResolvers<void>();
  const requests: string[] = [];
  serve(async (path) => {
    requests.push(path);
    await pending.promise;
    return Response.json(responses[path]);
  });
  try {
    await render();
    await until(() => requests.length === 4);
    expect(requests.sort()).toEqual(Object.keys(responses).sort());
    const skeletons = tree!.root.findAllByProps({ accessibilityRole: "progressbar" });
    expect(skeletons.map((node) => node.props.accessibilityLabel)).toEqual(expect.arrayContaining([
      "Loading token overview", "Loading price history", "Loading safety report", "Loading recent trades",
    ]));
    expect(texts()).not.toContain("Jupiter");
  } finally {
    pending.resolve();
  }
  await until(() => texts().includes("Jupiter"));
});

it.each(["light", "dark"])("renders all six attributed sections from recorded contracts in %s mode", async (scheme) => {
  mockScheme = scheme;
  jest.spyOn(Image, "getCachePathAsync").mockResolvedValue(null);
  const quoteAt = "2026-12-11T13:00:01.000Z";
  const chartAt = "2026-12-11T13:00:02.000Z";
  const safetyAt = "2026-12-11T13:00:03.000Z";
  const tradesAt = "2026-12-11T13:00:04.000Z";
  const timed = new Map([
    [tokenPath, { ...token, asOf: quoteAt }],
    [chartPath("1h"), { ...ohlcv, asOf: chartAt }],
    [`${tokenPath}/safety`, { ...safety, asOf: safetyAt }],
    [`${tokenPath}/trades`, { ...trades, asOf: tradesAt, stale: true }],
  ] as const);
  serve((path) => timed.has(path) ? Response.json(timed.get(path)) : undefined);
  await render();
  await until(() => texts().includes("Sell") && texts().includes("824,519") && texts().includes("Close $0.191515"));
  expect(texts()).toEqual(expect.arrayContaining([
    "Jupiter", "JUP", "$0.1915", "24h -4.67%", "$3.11M", "$1.31B", "$635.71M", "$2.60M", "824,519", "997 days",
    "Caution", ...safety.reasons.map((reason) => reason.text), "24.776%", "64.7052%", "Buy", "Sell", "$132.19", "$0.03",
    "2026-12-11 12:10:18 UTC",
  ]));
  expect(Image.getCachePathAsync).toHaveBeenCalledWith(token.token.imageUrl);
  expect(texts()).toContain("J");
  expect(tree!.root.findAllByType(Image).filter((image) => image.props.source?.uri)).toHaveLength(0);
  const cards = tree!.root.findAllByType(Card);
  for (const [label, sourceTime] of [
    ["Token overview", "As of 2026-12-11 13:00:01 UTC"],
    ["Price history", "As of 2026-12-11 13:00:02 UTC"],
    ["Market stats", "Market stats as of 2026-12-11 13:00:01 UTC"],
    ["Safety report", "As of 2026-12-11 13:00:03 UTC"],
    ["Top holders", "As of 2026-12-11 13:00:03 UTC"],
    ["Recent trades", "Cached as of 2026-12-11 13:00:04 UTC"],
  ]) {
    const block = cards.find((card) => card.findAllByType(Text).some(({ props }) => props.children === label));
    expect(block).toBeDefined();
    const visible = block!.findAllByType(Text).map(({ props }) => props.children);
    expect(visible).toContain(sourceTime);
    if (label === "Market stats") expect(visible).toContain("As of 2026-12-11 13:00:03 UTC");
    expectSingleMarketCredit(block!);
  }
  expect(tree!.root.findAllByType(Polyline)[0].props.points.split(" ")).toHaveLength(ohlcv.candles.length);
  expect(tree!.root.findAllByProps({ testID: "holder-bar-Top 10 holders" })[0].props.style.width).toBe("64.7052%");
  const change = tree!.root.findAllByType(Text).find((item) => item.props.children === "24h -4.67%")!;
  expect(StyleSheet.flatten(change.props.style).color).toBe(paletteForScheme(scheme === "light" ? "light" : "dark").tampered);
  await act(async () => control("token-check-safety").props.onPress());
  expect(mockSetParams).toHaveBeenCalledWith({ section: "safety" });
});

it("reads a touched point and requests each of the other three chart intervals", async () => {
  const requested: string[] = [];
  serve((path) => {
    const interval = /tf=(15m|4h|1d)&/.exec(path)?.[1];
    if (!interval) return undefined;
    requested.push(path);
    return Response.json({ ...ohlcv, tf: interval, candles: [] });
  });
  await render();
  await until(() => texts().includes("Close $0.191515"));
  await act(async () => {
    control("token-chart-plot", "onLayout").props.onLayout({ nativeEvent: { layout: { width: 280 } } });
  });
  await act(async () => {
    control("token-chart-touch").props.onPress({ nativeEvent: { locationX: 7 } });
  });
  expect(texts()).toContain("Close $0.190807");
  const chart = control("token-chart-touch", "onAccessibilityAction");
  await act(async () => chart.props.onAccessibilityAction({ nativeEvent: { actionName: "increment" } }));
  expect(texts()).toContain("Close $0.19257");

  for (const interval of ["15m", "4h", "1d"]) {
    await act(async () => control(`token-chart-${interval}`).props.onPress());
    await until(() => requested.includes(chartPath(interval)) && texts().includes("No candles for this interval. Try another interval."));
    expect(control(`token-chart-${interval}`).props.accessibilityState.selected).toBe(true);
  }
  await act(async () => control("token-chart-1h").props.onPress());
  expect(texts()).toContain("Close $0.191515");
});

it("keeps the quote and reasons visible when trades fail and retries only trades", async () => {
  let attempted = 0;
  const fetch = serve((path) => {
    if (path === `${tokenPath}/trades` && attempted++ === 0) return new Response(null, { status: 404 });
  });
  await render();
  await until(() => texts().includes("Retry recent trades") && texts().includes(safety.reasons[0].text));
  expect(texts()).toEqual(expect.arrayContaining(["Jupiter", "Market data was not found. Check the token and try again."]));
  const retry = tree!.root.findAllByType(Text).find((node) => node.props.children === "Retry recent trades")!;
  await act(async () => {
    let button = retry.parent;
    while (button && typeof button.props.onPress !== "function") button = button.parent;
    button!.props.onPress();
  });
  await until(() => texts().includes("Buy"));
  expect(attempted).toBe(2);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith(`/market/${tokenPath}`))).toHaveLength(1);
});

it("does not fetch for a malformed address", async () => {
  mockAddress = [mint, "not-a-mint"];
  const fetch = serve();
  await render();
  expect(texts()).toContain("Invalid token address");
  expect(fetch).not.toHaveBeenCalled();
});

it("reads stats at double text size and operates the chart, call and alert sheets by role", async () => {
  const restore = setLargePhoneText();
  try {
    serve();
    await render();
    await until(() => texts().includes("Jupiter") && texts().includes("Close $0.191515"));
    const screen = tree!.root;
    expect(byRole(screen, "header", "Jupiter").props.numberOfLines).toBeUndefined();
    const liquidity = byRole(screen, "text", "Liquidity: $3.11M");
    expect(StyleSheet.flatten(liquidity.props.style).flexBasis).toBe("100%");
    const chart = () => byRole(screen, "adjustable", "Candle close");
    const latest = chart().props.accessibilityValue.text;
    await act(async () => chart().props.onAccessibilityAction({ nativeEvent: { actionName: "decrement" } }));
    expect(chart().props.accessibilityValue.text).not.toBe(latest);
    await act(async () => chart().props.onAccessibilityAction({ nativeEvent: { actionName: "increment" } }));
    expect(chart().props.accessibilityValue.text).toBe(latest);
    await activate(screen, "button", "Call it");
    const call = screen.findByType(Modal);
    expect(byRole(call, "header", "Call it")).toBeDefined();
    await activate(call, "radio", "Down");
    expect(byRole(call, "radio", "Down").props.accessibilityState.checked).toBe(true);
    expect(byRole(call, "radio", "Up").props.accessibilityState.checked).toBe(false);
    expect(byRole(call, "button", "Sign and post call").props.accessibilityState.disabled).toBe(true);
    await activate(call, "button", "Close");
    await activate(screen, "button", "Set alert");
    const alert = screen.findByType(Modal);
    expect(byRole(alert, "header", "Room alerts")).toBeDefined();
    expectTouchTarget(byRole(alert, "radio", "Price move"));
    await activate(alert, "radio", "Price move");
    expect(byRole(alert, "textbox", "Window in minutes").props.value).toBe("15");
    await act(async () => byRole(alert, "textbox", "Threshold (%)").props.onChangeText("10"));
    expect(byRole(alert, "button", "Create alert").props.accessibilityState.disabled).toBe(false);
    await activate(alert, "button", "Close");
    expect(screen.findAllByType(Modal)).toHaveLength(0);
  } finally { await act(async () => restore()); }
});

it("shares the refreshed signed receipt into the selected room and opens the top pool", async () => {
  const opened = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  const fresh = { ...token, asOf: "2026-12-11T12:32:00.000Z", token: { ...token.token, priceUsd: "0.201234" } };
  let quotes = 0;
  serve((path) => path === tokenPath && quotes++ > 0 ? Response.json(fresh) : undefined);
  await render();
  await until(() => texts().includes("Jupiter"));
  await act(async () => control("token-geckoterminal").props.onPress());
  expect(opened).toHaveBeenCalledWith(`https://www.geckoterminal.com/solana/pools/${token.token.topPool.address}`);

  await act(async () => control("token-share").props.onPress());
  const room = control(`token-share-room-${roomId}`);
  await act(async () => { room.props.onPress(); room.props.onPress(); });
  await until(() => mockNavigate.mock.calls.length > 0);
  expect(mockNavigate).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId } });
  expect(openRoomSync).toHaveBeenCalledTimes(1);
  expect(openRoomSync).toHaveBeenCalledWith(roomId);
  expect(quotes).toBe(2);
  const nodes = await storage.nodesForRoom(roomId);
  expect(nodes).toHaveLength(1);
  expect(verifyNode(nodes[0])).toBe("verified");
  expect(nodes[0]).toMatchObject({
    type: "token_card", roomId, payload: { address: mint, snapshotAt: fresh.asOf, snapshotPriceUsd: fresh.token.priceUsd },
  });
});
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
