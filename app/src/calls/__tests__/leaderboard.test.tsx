import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { FlatList, Linking, Switch, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { ulid } from "ulidx";
import board from "../../../../server/test/contracts/calls-leaderboard.json";
import history from "../../../../server/test/contracts/calls.json";
import seeker from "../../../../server/test/contracts/seeker-verify.json";
import RoomCallsScreen from "@/app/room/[roomId]/calls";
import RoomScreen from "@/app/room/[roomId]/index";
import { bondGatewayBaseUrl, setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { generateKeypair } from "@/identity/keys";
import { formatPriceUsd } from "@/market/format";
import { isCallNodePayload } from "@/model/call";
import { explorerTxUrl } from "@/solana/explorer";
import { createSignedNode } from "@/state/engine";
import { useBond } from "@/state/store";
import { callHash } from "../payload";

let mockRoomId: string;
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ roomId: mockRoomId }), useRouter: () => ({ push: mockPush }), useIsFocused: () => true }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);

jest.setTimeout(25_000);
const [trader, agent] = board.leaderboard;
const [open, resolved] = history.calls;
const room = { id: board.room, title: "Morning crew", createdAt: open.call.entryAt };
const boardReply = jest.fn<Promise<Response>, []>();
const historyReply = jest.fn<Promise<Response>, []>();
let queries: QueryClient;
let tree: ReactTestRenderer;

beforeEach(() => {
  mockRoomId = room.id;
  mockPush.mockReset();
  boardReply.mockReset().mockImplementation(async () => Response.json(board));
  historyReply.mockReset().mockImplementation(async () => Response.json(history));
  queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, identity: { did, displayName: "Guest", kind: "human" }, secretKey, rooms: [room],
    members: { [room.id]: [
      { did: trader.did, displayName: "Mira", kind: "human", role: "member", joinedAt: room.createdAt },
      { did: agent.did, displayName: "Scout", kind: "agent", role: "agent", handle: "scout", joinedAt: room.createdAt },
    ] }, openRoomSync: async () => false, closeRoomSync: () => {},
  });
  const base = bondGatewayBaseUrl();
  const query = `?room=${encodeURIComponent(room.id)}`;
  setFetchImpl(async (url, init) => {
    if (url === `${base}/session/challenge`) return Response.json({ challenge: "rankings" });
    if (url === `${base}/session`) return Response.json({ token: "room-session", expiresAt: Date.now() + 3_600_000 });
    expect(init?.headers?.authorization).toBe("Bearer room-session");
    expect(init?.method).toBe("GET");
    if (url === `${base}/calls/leaderboard${query}`) return boardReply();
    if (url === `${base}/calls${query}`) return historyReply();
    throw new Error(`Unexpected URL: ${url}`);
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  queries.clear();
  useBond.setState(useBond.getInitialState(), true);
  setFetchImpl(null);
  invalidateSession();
  jest.restoreAllMocks();
});

async function render(element: ReactElement = <RoomCallsScreen />) {
  await act(async () => { tree = create(<QueryClientProvider client={queries}>{element}</QueryClientProvider>); });
}
function texts() { return tree.root.findAllByType(Text).map(({ props }) => props.children); }
async function waitFor(text: string) {
  const deadline = Date.now() + 12_000;
  while (!texts().includes(text)) {
    if (Date.now() >= deadline) throw new Error(`Waiting for ${text}. Visible: ${texts().join(" ")}`);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}
async function toggleCaller(key: string) {
  const target = tree.root.findAllByProps({ testID: `caller-${key}` }).find((node) => typeof node.props.onPress === "function");
  expect(target).toBeDefined();
  await act(async () => target!.props.onPress());
}
async function pull() { await act(async () => tree.root.findByType(FlatList).props.onRefresh()); }

it("opens Calls from the room header and does not fetch an unknown room", async () => {
  mockRoomId = ulid();
  useBond.setState({ rooms: [{ ...room, id: mockRoomId }] });
  await render(<RoomScreen />);
  const link = tree.root.findAllByProps({ accessibilityLabel: "Room calls" })[0];
  await act(async () => link.props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/room/[roomId]/calls", params: { roomId: mockRoomId } });
  mockRoomId = ulid();
  await act(async () => tree.update(<QueryClientProvider client={queries}><RoomCallsScreen /></QueryClientProvider>));
  expect(texts()).toContain("Room not found. Go back and pick one of your rooms.");
  expect(boardReply).not.toHaveBeenCalled();
  expect(historyReply).not.toHaveBeenCalled();
});

it("renders ranked members, filters verified Seekers and opens the selected caller's receipts", async () => {
  boardReply.mockImplementation(async () => Response.json({ ...board, leaderboard: [trader, { ...agent, sgtMint: seeker.sgtMint, caller: seeker.sgtMint }] }));
  historyReply.mockImplementation(async () => Response.json({ ...history, calls: [{ ...open, sgtMint: seeker.sgtMint }, resolved] }));
  await render();
  await waitFor("@scout");
  expect(texts()).toEqual(expect.arrayContaining([room.title, "#1", "Mira", "#2", "Agent", "Seeker", "Hit rate", "100%", "Average return", "Best call", "+4.67%", "Unscored", board.attribution.text]));
  expect(texts().filter((t) => t === "+4.67%")).toHaveLength(2);
  expect(texts().filter((t) => typeof t === "string" && t.endsWith(" · 1 call"))).toHaveLength(2);
  expect(tree.root.findAllByType(Avatar).map((a) => [a.props.did, a.props.kind])).toEqual([[trader.did, "human"], [agent.did, "agent"]]);

  await toggleCaller(`wallet:${trader.wallet}`);
  expect(texts()).toEqual(expect.arrayContaining(["Open calls (0)", "Resolved calls (1)", "Down · 24h", "Entry", "Close", "Final return", formatPriceUsd(resolved.entry.priceUsd, undefined, 6)]));
  expect(texts()).not.toContain(formatPriceUsd(resolved.call.entryPriceUsd, undefined, 6));
  const explore = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  await act(async () => tree.root.findAllByProps({ accessibilityLabel: "View call on Solana Explorer (Devnet)" })[0].props.onPress());
  expect(explore).toHaveBeenCalledWith(explorerTxUrl(resolved.signature, "devnet"));

  await act(async () => tree.root.findByType(Switch).props.onValueChange(true));
  expect(texts()).not.toContain("Mira");
  expect(texts()).not.toContain("Down · 24h");
  expect(texts()).toContain("#2");
  await toggleCaller(`seeker:${seeker.sgtMint}`);
  expect(texts()).toEqual(expect.arrayContaining(["Open calls (1)", "Resolved calls (0)", "Up · 24h", "Now", "Return so far", "+0.84%", formatPriceUsd(open.currentPriceUsd, undefined, 6)]));
  expect(boardReply).toHaveBeenCalledTimes(1);
  expect(historyReply).toHaveBeenCalledTimes(1);
});

it("refreshes both reads, retains receipts on failure and shows stale and pending marks", async () => {
  await render();
  await waitFor("Mira");
  await toggleCaller(`wallet:${agent.wallet}`);
  boardReply.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await pull();
  await waitFor("Showing the last update. Check your connection and retry.");
  expect(texts()).toContain("+0.84%");

  historyReply.mockResolvedValueOnce(Response.json({ ...history, calls: [{ ...open, currentPriceUsd: "0.00001234", returnPct: "-99.9935", stale: true }, resolved] }));
  const retry = tree.root.findAllByType(Button).find(({ props }) => props.title === "Retry")!;
  await act(async () => retry.props.onPress());
  await waitFor("-99.99%");
  expect(texts()).toContain("$0.00001234");
  expect(texts()).toContain("Last available price: 2026-12-11 12:30:00 UTC");

  historyReply.mockResolvedValueOnce(Response.json({ ...history, calls: [{ ...open, status: "awaiting_price", currentPriceUsd: null, priceAsOf: null, returnPct: null }, resolved] }));
  await pull();
  await waitFor("Awaiting close");
  expect(texts()).toEqual(expect.arrayContaining(["Pending", "Open calls (1)", "Resolved calls (0)"]));
  expect(boardReply).toHaveBeenCalledTimes(4);
  expect(historyReply).toHaveBeenCalledTimes(4);
});

it("rejects another room's response and distinguishes an empty Seeker filter from an empty room", async () => {
  historyReply.mockResolvedValueOnce(Response.json({ ...history, room: "other-room" }));
  await render();
  await waitFor("Could not load calls. Check your connection and retry.");
  expect(texts()).not.toContain("Mira");
  await pull();
  await waitFor("Mira");
  await act(async () => tree.root.findByType(Switch).props.onValueChange(true));
  expect(texts()).toContain("No attested Seeker calls in this room yet.");
  await act(async () => tree.root.findByType(Switch).props.onValueChange(false));
  boardReply.mockResolvedValueOnce(Response.json({ ...board, leaderboard: [] }));
  historyReply.mockResolvedValueOnce(Response.json({ ...history, calls: [] }));
  await pull();
  await waitFor("No verified calls yet. Open a token in the room and tap Call it.");
});

it("uses the matching signed room call for a token symbol and a member missing from the roster", async () => {
  const { did, secretKey } = generateKeypair();
  const anchor = { ...open, call: { ...open.call, did }, symbol: "JUP" };
  if (!isCallNodePayload(anchor)) throw new Error("Expected a valid contract anchor");
  const node = createSignedNode({ type: "call", author: { did, displayName: "Rin", kind: "human" }, roomId: room.id,
    lamport: 1, parentId: null, payload: anchor }, secretKey);
  useBond.setState({ nodes: { [room.id]: [node] } });
  boardReply.mockResolvedValueOnce(Response.json({ ...board, leaderboard: [{ ...agent, rank: 1, did }] }));
  historyReply.mockResolvedValueOnce(Response.json({ ...history, calls: [{ ...anchor, hash: callHash(anchor.call) }] }));
  await render();
  await waitFor("Rin");
  await toggleCaller(`wallet:${agent.wallet}`);
  expect(texts()).toContain("JUP");
  await act(async () => useBond.setState({ nodes: { [room.id]: [{ ...node, payload: { ...node.payload, symbol: "Wrong token" } }] } }));
  expect(texts()).not.toContain("Rin");
  expect(texts()).not.toContain("Wrong token");
});

it("reads again when a new call lands between the ranking and history reads", async () => {
  boardReply.mockResolvedValueOnce(Response.json({ ...board, leaderboard: [trader] }));
  await render();
  await waitFor("@scout");
  expect(boardReply).toHaveBeenCalledTimes(2);
  expect(historyReply).toHaveBeenCalledTimes(2);
  expect(texts()).toContain("Mira");
});
