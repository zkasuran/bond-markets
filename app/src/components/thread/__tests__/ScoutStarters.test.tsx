import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Text } from "react-native";
import RoomScreen from "@/app/room/[roomId]/index";
import type { AdapterEvent } from "@/bridge/adapter";
import { BondOwnGatewayAdapter } from "@/bridge/adapters/own";
import { generateKeypair } from "@/identity/keys";
import { verifyNode } from "@/identity/sign";
import { SCOUT_PROFILE } from "@/rooms/scout";
import { useWallet } from "@/solana/store";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import recorded from "../../../../../server/test/contracts/agent-market-cards.json";
import { shortMiddle } from "../receipt";

let mockRoom: string;
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ roomId: mockRoom }), useIsFocused: () => true, useRouter: () => ({}),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const runAgentTurn = jest.fn().mockResolvedValue(undefined);
const wallet = recorded.pnl.card.address;
let client: QueryClient;
let tree: ReactTestRenderer;

beforeEach(async () => {
  runAgentTurn.mockClear();
  const { did, secretKey } = generateKeypair();
  useBond.setState({ ready: true, storage: new MemoryStorage(), secretKey, identity: { did, kind: "human", displayName: "Mira" },
    runAgentTurn, openRoomSync: async () => false, closeRoomSync: () => {} });
  mockRoom = (await useBond.getState().createRoom("Crew")).id;
  client = new QueryClient();
});

async function openRoom() {
  await act(async () => { tree = create(<QueryClientProvider client={client}><RoomScreen /></QueryClientProvider>); });
}

afterEach(async () => {
  await act(async () => tree?.unmount());
  useBond.setState(useBond.getInitialState(), true);
  useWallet.setState(useWallet.getInitialState(), true);
  client.clear();
});

it.each([
  ["What is trending on Solana right now?", wallet],
  ["Is $BONK safe to hold?", wallet],
  ["Show my PnL", null],
  ["Show my PnL", wallet],
])("sends the %s starter to the market agent with wallet %s", async (prompt, connected) => {
  useWallet.setState({ connectedAddress: connected });
  await openRoom();
  expect(tree.root.findAllByProps({ accessibilityLabel: "Mention Bond" }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ accessibilityLabel: "Mention Scout" }).length).toBeGreaterThan(0);
  const includeWallet = prompt === "Show my PnL" && connected;
  const label = includeWallet ? `${prompt} for ${shortMiddle(wallet)}` : prompt;
  await act(async () => tree.root.findAllByProps({ accessibilityLabel: label })[0].props.onPress());
  const [posted] = await useBond.getState().storage!.nodesForRoom(mockRoom);
  expect(verifyNode(posted)).toBe("verified");
  expect(posted.payload).toEqual({ body: includeWallet ? `${prompt} for ${wallet}` : prompt, mentions: [SCOUT_PROFILE.did] });
  expect(runAgentTurn).toHaveBeenCalledTimes(1);
  expect(runAgentTurn).toHaveBeenCalledWith(mockRoom, posted.id, expect.objectContaining({ handle: "scout", bridgeId: "bond" }));
});

it("keeps Bond's starters in a saved room without Scout", async () => {
  const oldRoom = useBond.getState().members[mockRoom].filter((member) => member.handle !== "scout");
  useBond.setState({ members: { [mockRoom]: oldRoom } });
  await openRoom();
  expect(tree.root.findAllByType(Text).map((n) => n.props.children)).not.toContain("Show my PnL");
  await act(async () => tree.root.findAllByProps({ accessibilityLabel: "What skills can you run?" })[0].props.onPress());
  expect(runAgentTurn).toHaveBeenCalledWith(mockRoom, expect.any(String), expect.objectContaining({ handle: "bond" }));
});

it("reopens a market answer from the room log without another agent turn", async () => {
  const adapter = new BondOwnGatewayAdapter();
  const turn = jest.spyOn(adapter, "sendTurn").mockImplementation(async function* (): AsyncGenerator<AdapterEvent> {
    yield { kind: "tool_call", name: "trending_pools", args: {}, id: "pools" };
    yield { kind: "tool_result", id: "pools", result: recorded.pools };
    yield { kind: "text", delta: "Here are the trending pools." };
    yield { kind: "done" };
  });
  useBond.setState({ runAgentTurn: useBond.getInitialState().runAgentTurn,
    bridges: [{ id: "bond", kind: "bond", status: "connected", displayName: "Bond", adapter, config: { baseUrl: "https://bond.invalid/v1" } }] });
  const question = await useBond.getState().postText(mockRoom, null, "@scout what is trending?");
  const log = await useBond.getState().storage!.nodesForRoom(mockRoom);
  const answer = log.find((n) => n.parentId === question.id && n.type === "text")!;
  expect(answer.payload).toMatchObject({ body: "Here are the trending pools." });
  expect(log.find((n) => n.type === "tool_result")).toMatchObject({ parentId: answer.id, author: { did: SCOUT_PROFILE.did, kind: "agent" } });
  useBond.setState({ nodes: { [mockRoom]: log }, bridges: [] });
  await openRoom();
  const labels = tree.root.findAllByType(Text).map((n) => n.props.children);
  expect(labels).toEqual(expect.arrayContaining(["Trending Solana pools", "Punch / SOL · pumpswap", "Powered by Coingecko API"]));
  expect(turn).toHaveBeenCalledTimes(1);
});
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
