import { act, create, type ReactTestRenderer } from "react-test-renderer";
import safety from "../../../../server/test/contracts/market-safety.json";
import pnl from "../../../../server/test/contracts/market-wallet-pnl.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";
import TokenScreen from "../../app/token/[address]";
import WalletPnl from "../../app/pnl/[address]";
import { makeAdapter } from "../../bridge/registry";
import { Button } from "../../components/ui/Button";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { readMarketSafety, readMarketWalletPnl } from "../../market/contracts";
import { formatPriceUsd } from "../../market/format";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";
import { requireAuth } from "../../protection/gate";

jest.mock("../../protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ address: mockAddress, section: "safety", roomId: mockRoomId }),
}));
jest.mock("../../market/hooks", () => ({
  useMarketSafety: (address: unknown) => mockSafety(address),
  useMarketWalletPnl: (address: unknown) => mockPnl(address),
}));

let mockAddress: unknown;
let mockRoomId: string | undefined;
const mockRouter = { replace: jest.fn(), setParams: jest.fn(), navigate: jest.fn(), push: jest.fn(), dismissTo: jest.fn(), canGoBack: () => false };
const mockSafety = jest.fn();
const mockPnl = jest.fn();
let tree: ReactTestRenderer;
const originalBond = useBond.getInitialState();
const crew = { id: "01KBZQPZNP0M27MAP1HP1SK9Q5", title: "Crew", createdAt: safety.asOf };
const friends = { id: "01J5MBPCMZSGS1KNFF7H4RW2CY", title: "Friends", createdAt: safety.asOf };
const scout = {
  did: "did:bond:scout", displayName: "Scout", handle: "scout", bridgeId: "bond", kind: "agent", role: "agent", joinedAt: safety.asOf,
} as const;

afterEach(() => {
  act(() => tree?.unmount());
  useBond.setState(originalBond, true);
  mockRoomId = undefined;
  jest.clearAllMocks();
});

function renderSafety(data = readMarketSafety(safety)) {
  mockAddress = data.address;
  mockSafety.mockReturnValue({ data, error: null });
  act(() => { tree = create(<TokenScreen />); });
}

function button(title: string) {
  const control = tree.root.findAllByType(Button).find((node) => node.props.title === title);
  if (!control) throw new Error(`Missing button: ${title}`);
  return control;
}

async function tap(title: string) {
  await act(async () => button(title).props.onPress());
}

function localRooms() {
  const storage = new MemoryStorage();
  const { did, secretKey } = generateKeypair();
  useBond.setState({
    rooms: [crew, friends], nodes: {}, members: {}, storage, secretKey,
    identity: { did, displayName: "Mira", kind: "human" }, openRoomSync: async () => false,
  });
  return storage;
}

it("shows the scanned token’s safety reasons, verdict, data time and source", () => {
  renderSafety();
  expect(mockSafety).toHaveBeenCalledWith(safety.address);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain(safety.verdict.toUpperCase());
  for (const reason of safety.reasons) expect(text).toContain(reason.text);
  for (const value of ["Key numbers", "$1,827.61", "19.7 / 100", "11 buys / 4 sells", "19 minutes", "1.75%", "Unknown"]) {
    expect(text).toContain(value);
  }
  expect(text).toContain(new Date(safety.asOf).toLocaleString());
  expectSingleMarketCredit(tree.root);
  act(() => tree.root.findByProps({ title: "View token details" }).props.onPress());
  expect(mockRouter.setParams).toHaveBeenCalledWith({ section: "details" });
});

it.each([
  ["ok", "These checks found no warning signs."],
  ["caution", "Some checks found warning signs."],
  ["danger", "At least one check found a serious warning."],
  ["unknown", "There is not enough data to give a verdict."],
] as const)("shows the %s verdict and its finding without relying on color", (verdict, summary) => {
  renderSafety(readMarketSafety({
    ...safety, verdict, reasons: [{ code: "honeypot", level: verdict, text: "Selling check result.", value: null }],
  }));
  const text = JSON.stringify(tree.toJSON());
  for (const label of [verdict.toUpperCase(), summary, "Ability to sell", "Selling check result.", "Ask the room", "Ask @scout"]) {
    expect(text).toContain(label);
  }
});

it("posts one signed copy of the displayed check in the room the user picks", async () => {
  const log = localRooms();
  renderSafety(readMarketSafety({ ...safety, stale: true }));
  await tap("Ask the room");
  expect(await log.roomIds()).toEqual([]);

  // A background refresh while choosing a room must not change the displayed receipt.
  mockSafety.mockReturnValue({ data: readMarketSafety({ ...safety, stale: false, asOf: "2026-12-11T12:33:00.000Z" }), error: null });
  act(() => tree.update(<TokenScreen />));
  const choose = button(friends.title).props.onPress;
  await act(async () => { choose(); choose(); });

  const [node] = await log.nodesForRoom(friends.id);
  expect(await log.nodesForRoom(friends.id)).toHaveLength(1);
  expect(await log.nodesForRoom(crew.id)).toEqual([]);
  expect(node).toMatchObject({ type: "safety_card", roomId: friends.id, payload: {
    address: safety.address, verdict: safety.verdict, snapshotAt: safety.asOf, stale: true,
    reasons: safety.reasons.map(({ code, text, level }) => ({ code, text, level })),
  } });
  expect(verifyNode(node)).toBe("verified");
  expect(mockRouter.navigate).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: friends.id } });
});

it("keeps the picker available after a failed write so it can be retried", async () => {
  const log = localRooms();
  jest.spyOn(log, "append").mockRejectedValueOnce(new Error("Could not save this card. Try again."));
  renderSafety();
  await tap("Ask the room");
  await tap(crew.title);
  expect(JSON.stringify(tree.toJSON())).toContain("Could not save this card. Try again.");
  expect(mockRouter.navigate).not.toHaveBeenCalled();
  expect(await log.roomIds()).toEqual([]);
  await tap(crew.title);
  expect(await log.nodesForRoom(crew.id)).toHaveLength(1);
});

it("leaves the safety check out of the room when signing is declined", async () => {
  const log = localRooms();
  renderSafety();
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, method: "pin", trigger: "unlockKey", outcome: "cancelled" });
  await tap("Ask the room");
  await tap(crew.title);
  expect(JSON.stringify(tree.toJSON())).toContain("Signing was not approved.");
  expect(await log.roomIds()).toEqual([]);
  expect(mockRouter.navigate).not.toHaveBeenCalled();
});

it("opens the only room with Scout and does not send a message", async () => {
  const log = localRooms();
  useBond.setState({ members: { [friends.id]: [scout] } });
  renderSafety();
  await tap("Ask @scout");
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: friends.id, safetyMint: safety.address } });
  expect(await log.roomIds()).toEqual([]);
});

it("returns to the source room with a Scout draft even when another room has Scout", async () => {
  const log = localRooms();
  useBond.setState({ members: { [crew.id]: [scout], [friends.id]: [scout] } });
  mockRoomId = crew.id;
  renderSafety();
  await tap("Ask @scout");
  await tap("Ask @scout");
  expect(mockRouter.dismissTo).toHaveBeenCalledTimes(2);
  const [first, second] = mockRouter.dismissTo.mock.calls.map(([target]) => target);
  for (const target of [first, second]) {
    expect(target).toMatchObject({ pathname: "/room/[roomId]", params: { roomId: crew.id, safetyMint: safety.address, safetyDraftId: expect.any(String) } });
  }
  expect(first.params.safetyDraftId).not.toBe(second.params.safetyDraftId);
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(await log.roomIds()).toEqual([]);
});

it("offers to add Scout to an older room before opening its draft", async () => {
  const log = localRooms();
  useBond.setState({ bridges: [
    { id: "bond", kind: "bond", displayName: "Bond gateway", status: "connected", adapter: makeAdapter("bond"), config: { baseUrl: "" } },
  ] });
  renderSafety();
  await tap("Ask @scout");
  expect(useBond.getState().members[crew.id]).toBeUndefined();
  await tap("Add @scout to Crew");
  expect(useBond.getState().members[crew.id]).toMatchObject([{ kind: "agent", handle: "scout", bridgeId: "bond" }]);
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: crew.id, safetyMint: safety.address } });
  expect(await log.roomIds()).toEqual([]);
});

it("shows signed PnL totals only from the requested wallet and links back to token safety", () => {
  mockAddress = pnl.address;
  mockPnl.mockReturnValue({ data: readMarketWalletPnl({ ...pnl, stale: true }), error: null });
  act(() => { tree = create(<WalletPnl />); });
  expect(mockPnl).toHaveBeenCalledWith(pnl.address);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain(pnl.address);
  expect(text).toContain(formatPriceUsd(pnl.totalRealizedPnlUsd));
  expect(text).toContain(formatPriceUsd(pnl.totalUnrealizedPnlUsd));
  expect(text).toContain("Cached as of");
  expectSingleMarketCredit(tree.root);
  act(() => tree.root.findByProps({ title: "Check this address as a token" }).props.onPress());
  expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: pnl.address, section: "safety" } });
});

it("validates deep-link params and provides loading and retry states", () => {
  mockAddress = [pnl.address, safety.address];
  const refetch = jest.fn();
  mockPnl.mockReturnValue({ error: null, refetch });
  act(() => { tree = create(<WalletPnl />); });
  expect(mockPnl).toHaveBeenCalledWith(null);
  expect(JSON.stringify(tree.toJSON())).toContain("Scan a valid Solana address");
  mockAddress = pnl.address;
  act(() => tree.update(<WalletPnl />));
  expect(tree.root.findByProps({ accessibilityLabel: "Loading Wallet PnL" })).toBeDefined();
  mockPnl.mockReturnValue({ error: new Error("Check your connection."), refetch });
  act(() => tree.update(<WalletPnl />));
  expect(JSON.stringify(tree.toJSON())).toContain("Check your connection.");
  act(() => tree.root.findAllByType(Button).find((b) => b.props.title === "Retry report")!.props.onPress());
  expect(refetch).toHaveBeenCalledTimes(1);
});
