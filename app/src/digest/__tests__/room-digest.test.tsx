import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Switch } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import RoomSettingsScreen from "@/app/room/[roomId]/settings";
import { setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { MessageNode } from "@/components/thread/MessageNode";
import { generateKeypair } from "@/identity/keys";
import { MARKET_ATTRIBUTION } from "@/market/contracts";
import type { RoomDigestPayload } from "@/model/room-digest";
import { createSignedNode } from "@/state/engine";
import { useBond } from "@/state/store";
import { MemoryStorage } from "@/store/memory";
import * as sync from "@/sync/client";
import disabled from "../../../../server/test/contracts/room-digest-disabled.json";
import enabled from "../../../../server/test/contracts/room-digest-enabled.json";

const ROOM = { id: "01KABCDEF0123456789ABCDEFG", title: "New York desk", createdAt: "2026-12-10T13:00:00.000Z" };
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ roomId: ROOM.id }), useRouter: () => ({}), useIsFocused: () => true }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/rooms/use-skr-holders", () => ({ useSkrHolders: () => ({}) }));
jest.mock("@/solana/store", () => ({ useWallet: { getState: () => ({}) } }));
jest.mock("@/skills/registry", () => ({ useSkills: { getState: () => ({}) } }));

let tree: TestRenderer.ReactTestRenderer | undefined;
let cache: QueryClient | undefined;
const originalResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;

beforeEach(() => {
  invalidateSession();
  notifyManager.setScheduler((callback) => queueMicrotask(callback));
  jest.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...originalResolvedOptions.call(this), timeZone: enabled.timeZone };
  });
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  cache?.clear();
  cache = undefined;
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  setFetchImpl(null);
  jest.restoreAllMocks();
});

function phone(role: "owner" | "member") {
  const signer = generateKeypair();
  const identity = { did: signer.did, kind: "human" as const, displayName: "Elena" };
  const add = createSignedNode({ roomId: ROOM.id, parentId: null, author: identity, type: "watch", lamport: 1,
    payload: { action: "add", address: JUP, symbol: "JUP" } }, signer.secretKey);
  useBond.setState({ rooms: [ROOM], identity, secretKey: signer.secretKey,
    members: { [ROOM.id]: [{ ...identity, joinedAt: ROOM.createdAt, role }] }, nodes: { [ROOM.id]: [add] } });
  return add;
}

async function settingsScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  cache = client;
  await act(async () => {
    tree = TestRenderer.create(<QueryClientProvider client={client}><RoomSettingsScreen /></QueryClientProvider>);
  });
}

function toggle() { return tree!.root.findByType(Switch); }

it("loads the room owner's setting and persists opt-in and opt-out through one switch", async () => {
  const watch = phone("owner");
  const updates: unknown[] = [];
  let setting: { enabled: boolean; timeZone: string | null } = disabled;
  let fail = false;
  setFetchImpl(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/session/challenge") return Response.json({ challenge: "fixture-challenge" });
    if (path === "/v1/session") return Response.json({ token: "fixture-session", expiresAt: Date.now() + 3_600_000 });
    expect(path).toBe(`/v1/rooms/${ROOM.id}/digest`);
    expect(init?.headers?.authorization).toBe("Bearer fixture-session");
    if (init?.method === "GET") return Response.json(setting);
    const update = JSON.parse(init?.body ?? "");
    updates.push(update);
    if (fail) return Response.json({}, { status: 503 });
    setting = update.enabled ? enabled : disabled;
    return Response.json(setting);
  });

  await settingsScreen();
  expect(toggle().props).toMatchObject({ accessibilityLabel: "Daily digest", value: false, disabled: false });
  await act(async () => { toggle().props.onValueChange(true); });
  expect(toggle().props.value).toBe(true);
  expect(JSON.stringify(tree!.toJSON())).toContain("8:00 AM (America/New_York)");
  expect(updates[0]).toEqual({ enabled: true, timeZone: enabled.timeZone, title: ROOM.title, createdAt: ROOM.createdAt,
    watch: [JSON.parse(JSON.stringify(watch))] });

  fail = true;
  await act(async () => { toggle().props.onValueChange(false); });
  expect(toggle().props.value).toBe(true);
  expect(JSON.stringify(tree!.toJSON())).toContain("Check your connection and try again");
  fail = false;
  await act(async () => { toggle().props.onValueChange(false); });
  expect(updates.slice(1)).toEqual([{ enabled: false }, { enabled: false }]);
  expect(toggle().props.value).toBe(false);
});

it("does not offer the room-wide setting to a guest", async () => {
  phone("member");
  const requests = jest.fn();
  setFetchImpl(requests);
  await settingsScreen();
  expect(tree!.root.findAllByType(Switch)).toHaveLength(0);
  expect(requests).not.toHaveBeenCalled();
});

function signedDigest() {
  const signer = generateKeypair();
  const until = "2026-12-11T13:00:00.000Z";
  const payload: RoomDigestPayload = {
    day: "2026-12-11", timeZone: enabled.timeZone, since: ROOM.createdAt, until,
    watch: { total: 1, asOf: until, tokens: [{ address: JUP, symbol: "JUP", priceUsd: "0.19151507483489527", change24hPct: "-4.665811713876389" }] },
    calls: { openedCount: 0, resolvedCount: 0, pendingCount: 0, opened: [], resolved: [] },
    alerts: { count: 0, fired: [] }, trending: null, attribution: MARKET_ATTRIBUTION,
  };
  const author = { kind: "agent" as const, did: signer.did, displayName: "Scout" };
  return createSignedNode({ roomId: ROOM.id, parentId: null, author, type: "room_digest", lamport: Date.parse(until), payload }, signer.secretKey);
}

it("renders the signed Scout digest as one agent message and rejects edits to its figures", () => {
  const node = signedDigest();
  const receipt = (entry: typeof node) => <MessageNode row={{ node: entry, depth: 0, hiddenCount: 0 }} streaming={false}
    onReply={jest.fn()} onToggleCollapse={jest.fn()} />;
  act(() => { tree = TestRenderer.create(receipt(node)); });
  const output = JSON.stringify(tree!.toJSON());
  for (const text of ["Scout", "AGENT", "Morning digest", "Watchlist", "JUP", "-4.67%", "Calls", "Alerts", "Top trending Solana pool", MARKET_ATTRIBUTION.text]) {
    expect(output).toContain(text);
  }
  act(() => { tree!.update(receipt({ ...node, payload: { ...node.payload, alerts: { count: 8, fired: [] } } })); });
  expect(JSON.stringify(tree!.toJSON())).toContain("Digest receipt is invalid");
});

it("does not acknowledge unwitnessed chat when the phone already has a digest", async () => {
  const watch = phone("member");
  const digest = signedDigest();
  const storage = new MemoryStorage();
  await storage.appendMany([watch, digest]);
  expect(await storage.maxLamport(ROOM.id)).toBe(digest.lamport);
  useBond.setState({ storage, nodes: { [ROOM.id]: [watch, digest] } });
  jest.spyOn(sync, "isSyncAvailable").mockReturnValue(true);
  jest.spyOn(sync.SyncClient.prototype, "start").mockImplementation(() => {});
  const create = jest.spyOn(sync, "createSyncClient");
  try {
    expect(await useBond.getState().openRoomSync(ROOM.id)).toBe(true);
    const [{ sinceLamport }] = create.mock.calls[0];
    await expect(sinceLamport()).resolves.toBe(watch.lamport);
  } finally {
    useBond.getState().closeRoomSync(ROOM.id);
  }
});
