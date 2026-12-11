import { environmentManager, notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import RoomScreen from "@/app/room/[roomId]/index";
import { bondGatewayBaseUrl, setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { CallSheet } from "@/calls/CallSheet";
import { Button } from "@/components/ui/Button";
import { generateKeypair } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import { formatMarketTime } from "@/market/format";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import { Composer } from "../Composer";
import { TokenCommandReport, WalletPnlCommand } from "../CommandReports";
import { TokenChoices } from "../TokenSuggestions";
import fiat from "../../../../../server/test/contracts/market-fiat.json";
import pnl from "../../../../../server/test/contracts/market-wallet-pnl.json";
import prices from "../../../../../server/test/contracts/market-prices.json";
import safety from "../../../../../server/test/contracts/market-safety.json";
import search from "../../../../../server/test/contracts/market-search.json";
import quote from "../../../../../server/test/contracts/market-token.json";
import trending from "../../../../../server/test/contracts/market-trending.json";
import { expectSingleMarketCredit } from "../../../../test/market-credit";

const mockRoom = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const mockRouter = { push: jest.fn() };
const mockBinding = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useIsFocused: () => true, useLocalSearchParams: () => ({ roomId: mockRoom }) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@/solana/binding", () => ({ ...jest.requireActual("@/solana/binding"), loadBinding: (did: string) => mockBinding(did) }));

const mint = quote.token.address;
const alt = search.results[0];
const scout = { did: "did:bond:scout", kind: "agent", role: "agent", displayName: "Scout", handle: "scout", joinedAt: quote.asOf } as const;
const original = useBond.getState();
const post = jest.fn();
let requests: string[];
let results: typeof search.results;
let client: QueryClient;
let tree: ReactTestRenderer;

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ["queueMicrotask"] });
  environmentManager.setIsServer(() => false);
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  requests = [];
  results = search.results;
  mockBinding.mockReset().mockResolvedValue(null);
  mockRouter.push.mockClear();
  post.mockClear();
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, rooms: [{ id: mockRoom, title: "Crew", createdAt: quote.asOf }],
    members: { [mockRoom]: [scout] }, nodes: {}, identity: { did, kind: "human", displayName: "Mira" }, secretKey,
    storage: new MemoryStorage(), openRoomSync: async () => false, closeRoomSync: () => {}, postText: post });
  setFetchImpl(async (url, init) => {
    const path = url.slice(bondGatewayBaseUrl().length);
    if (path === "/session/challenge") return Response.json({ challenge: "composer" });
    if (path === "/session") return Response.json({ token: "composer-session", expiresAt: Date.now() + 3_600_000 });
    requests.push(`${init?.method} ${path}`);
    if (path.startsWith("/market/search?")) return Response.json({ ...search, results });
    if (path === "/market/trending") return Response.json(trending);
    if (path.startsWith("/market/prices?")) {
      const mints = new URL(url).searchParams.get("addresses")?.split(",") ?? [];
      return Response.json({ ...prices, prices: prices.prices.filter(({ address }) => mints.includes(address)) });
    }
    if (path.startsWith("/market/fiat?")) return Response.json(fiat);
    if (path === `/market/wallet/${pnl.address}/pnl`) return Response.json(pnl);
    if (path === `/market/token/${safety.address}/safety`) return Response.json(safety);
    if (path === `/market/token/${mint}`) return Response.json(quote);
    if (path === `/market/token/${alt.address}`) return Response.json({ ...quote, token: { ...quote.token, address: alt.address, symbol: results[0].symbol } });
    if (path === `/alerts?room=${mockRoom}`) return Response.json({ rules: [] });
    return new Response(null, { status: 404 });
  });
  await act(async () => { tree = create(<QueryClientProvider client={client}><RoomScreen /></QueryClientProvider>); });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  client.clear();
  invalidateSession();
  setFetchImpl(null);
  useBond.setState(original, true);
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  environmentManager.setIsServer(() => typeof window === "undefined");
  jest.useRealTimers();
});

const input = () => tree.root.findByType(Composer).findByType(TextInput);
const sendButton = () => tree.root.findAllByProps({ testID: "composer-send" })[0];
const control = (label: string) => tree.root.findAllByProps({ accessibilityLabel: label })[0];
const text = () => tree.root.findAllByType(Text).flatMap(({ props }) => props.children).join(" ");
function expectTimedCredit(block: ReactTestInstance, asOf: string) {
  const time = formatMarketTime(asOf);
  const labels = block.findAllByType(Text).flatMap(({ props }) => props.children);
  expect(labels.filter((label) => typeof label === "string" && label.includes(time))).toHaveLength(1);
  expectSingleMarketCredit(block);
}
async function edit(body: string) { await act(async () => input().props.onChangeText(body)); }
async function send() { await act(async () => { await sendButton().props.onPress(); }); }
async function tap(label: string) { await act(async () => control(label).props.onPress()); }
async function advance(ms: number) { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); }

it("debounces search and signs the selected mint even when another token uses its ticker", async () => {
  post.mockImplementationOnce(original.postText);
  results = [{ ...alt, symbol: "JUP" }, ...search.results.slice(1)];
  await edit("Watching $j");
  await advance(100);
  await edit("Watching $ju");
  await advance(100);
  await edit("Watching $jup");
  expect(requests).toEqual([]);
  await advance(300);
  expect(requests).toEqual(["GET /market/search?q=JUP"]);
  expect(sendButton().props.disabled).toBe(true);
  expect(control(`Choose JUP ${alt.address}`)).toBeDefined();
  expectTimedCredit(tree.root.findByType(TokenChoices), search.asOf);
  await tap(`Choose JUP ${mint}`);
  expect(input().props.value).toBe("Watching $JUP ");
  await edit("Watching $JUP now");
  await send();
  expect(post).toHaveBeenCalledWith(mockRoom, null, "Watching $JUP now", [], expect.objectContaining({
    tokenCard: expect.objectContaining({ address: mint, snapshotPriceUsd: quote.token.priceUsd }),
  }));
  const [receipt] = await useBond.getState().storage!.nodesForRoom(mockRoom);
  expect(verifyNode(receipt)).toBe("verified");
  expect(receipt.payload).toMatchObject({ address: mint, body: "Watching $JUP now" });
});

it("shows trending mints on bare $ and restores @mention completion as the draft changes", async () => {
  await edit("$");
  await advance(300);
  const first = trending.pools[0].baseToken;
  expect(control(`Choose ${first.symbol} ${first.address}`)).toBeDefined();
  expectTimedCredit(tree.root.findByType(TokenChoices), trending.asOf);
  await edit("Ask @sc");
  expect(control("Token suggestions")).toBeUndefined();
  await tap("Address Scout, @scout");
  expect(input().props.value).toBe("Ask @scout ");
  expect(control("Mention Scout").props.accessibilityState.selected).toBe(true);
  await send();
  expect(post).toHaveBeenCalledWith(mockRoom, null, "Ask @scout", [], expect.objectContaining({ tokenCard: undefined }));
});

it.each([mint, `https://pump.fun/coin/${mint}`, `https://dexscreener.com/solana/${quote.token.topPool.address}`])(
  "opens the token card for %s without posting or losing the draft", async (reference) => {
    await edit(reference);
    await tap("Show token card");
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/token/[address]", params: expect.objectContaining({ address: mint }) });
    expect(input().props.value).toBe(reference);
    expect(post).not.toHaveBeenCalled();
  },
);

it("keeps an invalid command editable and only posts the literal command on explicit request", async () => {
  const invalid = "/call $JUP down soon";
  await edit(invalid);
  expect(text()).toContain("/call <token> up|down 24h|7d");
  expect(sendButton().props.disabled).toBe(true);
  await send();
  expect(post).not.toHaveBeenCalled();
  await tap("Use command as plain text");
  await send();
  expect(post).toHaveBeenCalledWith(mockRoom, null, invalid, [], expect.objectContaining({ tokenCard: undefined }));
  expect(requests).toEqual([]);
});

it("resolves the price command by exact symbol and opens the quote in its source room", async () => {
  await edit("/price JUP");
  await send();
  await advance(300);
  expect(text()).toContain(quote.token.name);
  expectTimedCredit(tree.root.findByType(TokenCommandReport), quote.asOf);
  await act(async () => tree.root.findByProps({ title: "Show token card" }).props.onPress());
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: mint, roomId: mockRoom, section: "details" } });
  expect(post).not.toHaveBeenCalled();
});

it("opens a mint's safety reasons from its share link", async () => {
  await edit(`/safety solscan.io/token/${safety.address}`);
  await send();
  expect(text()).toContain(safety.reasons[0].text);
  expectTimedCredit(tree.root.findByType(TokenCommandReport), safety.asOf);
  expect(requests).toEqual([`GET /market/token/${safety.address}/safety`]);
  expect(post).not.toHaveBeenCalled();
});

it("asks which mint a duplicate ticker means before opening the native call sheet", async () => {
  results = [{ ...alt, symbol: "JUP" }, ...search.results.slice(1)];
  await edit("/call $JUP down 7d");
  await send();
  await advance(300);
  expect(control("Down")).toBeUndefined();
  expectTimedCredit(tree.root.findByType(TokenChoices), search.asOf);
  await tap(`Choose JUP ${mint}`);
  expect(control("Down").props.accessibilityState.checked).toBe(true);
  expect(control("7d").props.accessibilityState.checked).toBe(true);
  expect(control("Up").props.accessibilityState.checked).toBe(false);
  expect(requests).toContain(`GET /market/prices?addresses=${mint}`);
  expectTimedCredit(tree.root.findByType(CallSheet), prices.asOf);
  expect(post).not.toHaveBeenCalled();
});

it("prefills a below alert without registering it", async () => {
  const threshold = "0.0000000000000012300";
  await edit(`/alert ${mint} below ${threshold}`);
  await send();
  expect(control("Price below").props.accessibilityState.checked).toBe(true);
  expect(control("Threshold (USD)").props.value).toBe(threshold);
  expect(requests).toEqual([`GET /alerts?room=${mockRoom}`]);
});

it("uses a picked mint in a slash command even after its direction and threshold are typed", async () => {
  results = [{ ...alt, symbol: "JUP" }, ...search.results.slice(1)];
  await edit("/alert $ju");
  await advance(300);
  await tap(`Choose JUP ${alt.address}`);
  await edit(`${input().props.value}above .0123`);
  await send();
  expect(control("Price above").props.accessibilityState.checked).toBe(true);
  expect(control("Threshold (USD)").props.value).toBe("0.0123");
  expect(text()).toContain(alt.address.slice(0, 6));
  expect(requests).not.toContain("GET /market/search?q=JUP");
});

it("cancels a token lookup when the review closes and leaves other links as chat", async () => {
  await edit("/price UNKNOWN");
  await send();
  await act(async () => tree.root.findByProps({ title: "Close" }).props.onPress());
  await advance(300);
  await edit(`https://solscan.io.example/token/${mint}`);
  expect(control("Show token card")).toBeUndefined();
  expect(sendButton().props.accessibilityLabel).toBe("Send message");
  expect(requests).toEqual([]);
});

it("prefills the room's split form with the requested amount and currency", async () => {
  await edit("/split 500.50 inr");
  await send();
  expect(control("Bill total (INR)").props.value).toBe("500.50");
  expect(control("Split a bill").props.accessibilityState.selected).toBe(true);
  expect(control("INR").props.accessibilityState.selected).toBe(true);
  expect(tree.root.findAllByType(Button).some((b) => b.props.title === "Request split")).toBe(true);
  expect(post).not.toHaveBeenCalled();
});

it("reads PnL for the bound wallet only after opening the command", async () => {
  mockBinding.mockResolvedValue({ walletAddress: pnl.address });
  await edit("/pnl");
  expect(requests).toEqual([]);
  await send();
  expect(mockBinding).toHaveBeenCalledWith(useBond.getState().identity!.did);
  expect(requests).toEqual([`GET /market/wallet/${pnl.address}/pnl`]);
  expect(text()).toContain(pnl.totalRealizedPnlUsd);
  expect(text()).toContain(pnl.totalUnrealizedPnlUsd);
  expectTimedCredit(tree.root.findByType(WalletPnlCommand), pnl.asOf);
  await act(async () => tree.root.findByProps({ title: "View wallet report" }).props.onPress());
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/pnl/[address]", params: { address: pnl.address } });
  expect(post).not.toHaveBeenCalled();
});

it("offers wallet binding instead of querying an unbound address", async () => {
  await edit("/pnl");
  await send();
  await act(async () => tree.root.findByProps({ title: "Open Wallet" }).props.onPress());
  expect(mockRouter.push).toHaveBeenCalledWith("/wallet");
  expect(requests).toEqual([]);
});
