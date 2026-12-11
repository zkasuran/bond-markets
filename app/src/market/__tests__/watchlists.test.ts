import token from "../../../../server/test/contracts/market-token.json";
import prices from "../../../../server/test/contracts/market-prices.json";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { isType } from "../../model/messages";
import type { Identity } from "../../model/node";
import type { WatchPayload } from "../../model/watch";
import { createSignedNode } from "../../state/engine";
import { useBond } from "../../state/store";
import { MemoryStorage } from "../../store/memory";
import { PERSONAL_WATCHLIST_KEY, readPersonalWatchlist } from "../personal-watchlist";
import { roomWatchlist } from "../room-watchlist";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const jup = token.token.address;
const sol = prices.prices.find(({ address }) => address !== jup)!.address;
const ROOM = "room-watch-test";

function device(displayName: string) {
  const { did, secretKey } = generateKeypair();
  const identity: Identity = { did, displayName, kind: "human" };
  return {
    identity, secretKey,
    watch: (payload: WatchPayload, lamport: number, roomId = ROOM) =>
      createSignedNode({ roomId, type: "watch", payload, lamport, author: identity, parentId: null }, secretKey),
  };
}

it("signs both watch actions and rejects malformed watch payloads even with a valid signature", () => {
  const peer = device("Trader");
  const add = peer.watch({ action: "add", address: jup, symbol: "JUP" }, 1);
  const remove = peer.watch({ action: "remove", address: jup }, 2);
  for (const node of [add, remove]) {
    expect(isType(node, "watch")).toBe(true);
    expect(verifyNode(JSON.parse(JSON.stringify(node)))).toBe("verified");
  }
  expect(verifyNode({ ...add, payload: remove.payload })).toBe("tampered");

  const malformed = peer.watch({ action: "add", address: jup, symbol: "JUP\u202e" }, 3);
  expect(verifyNode(malformed)).toBe("verified");
  expect(isType(malformed, "watch")).toBe(false);
  expect(isType({ ...malformed, payload: { action: "add", address: ` ${jup}` } }, "watch")).toBe(false);
});

it("retains order on repeated adds and moves a removed and re-added token to the end", () => {
  const peer = device("Trader");
  const a = peer.watch({ action: "add", address: jup, symbol: "JUP" }, 1);
  const b = peer.watch({ action: "add", address: sol, symbol: "SOL" }, 2);
  const update = peer.watch({ action: "add", address: jup, symbol: "Jupiter" }, 3);
  const remove = peer.watch({ action: "remove", address: jup }, 4);
  const again = peer.watch({ action: "add", address: jup, symbol: "JUP" }, 5);
  expect(roomWatchlist(ROOM, [b, update, a, a])).toEqual([
    { address: jup, symbol: "Jupiter" }, { address: sol, symbol: "SOL" },
  ]);
  expect(roomWatchlist(ROOM, [update, remove, b, a]).map(({ address }) => address)).toEqual([sol]);
  expect(roomWatchlist(ROOM, [again, update, remove, b, a]).map(({ address }) => address)).toEqual([sol, jup]);
});

it("resolves a same-clock conflict consistently across devices and ignores injected changes", () => {
  const peers = [device("Alice"), device("Bob")];
  const [lower, higher] = peers[0].identity.did < peers[1].identity.did ? peers : peers.reverse();
  const add = lower.watch({ action: "add", address: jup }, 1);
  const remove = higher.watch({ action: "remove", address: jup }, 1);
  const wrongRoom = lower.watch({ action: "add", address: jup }, 2, "another-room");
  const unsigned = { ...add, lamport: 3, sig: undefined };
  const tampered = { ...add, lamport: 4 };
  const nodes = [remove, unsigned, add, wrongRoom, tampered];
  expect(roomWatchlist(ROOM, nodes)).toEqual([]);
  expect(roomWatchlist(ROOM, [...nodes].reverse())).toEqual([]);
  const later = lower.watch({ action: "add", address: jup, symbol: "JUP" }, 2);
  expect(roomWatchlist(ROOM, [later, ...nodes])).toEqual([{ address: jup, symbol: "JUP" }]);
});

it("serializes writes to separate personal storage and the signed room log", async () => {
  const saved = useBond.getState();
  const storage = new MemoryStorage();
  const { identity, secretKey } = device("Trader");
  useBond.setState({ identity, secretKey, storage, personalWatchlist: [], rooms: [{ id: ROOM, title: "Crew", createdAt: "" }], nodes: {} });
  try {
    const { postWatch, setPersonalWatch } = useBond.getState();
    await Promise.all([
      setPersonalWatch({ action: "add", address: jup, symbol: "JUP" }),
      setPersonalWatch({ action: "add", address: sol, symbol: "SOL" }),
    ]);
    expect(await readPersonalWatchlist(storage)).toEqual([{ address: jup, symbol: "JUP" }, { address: sol, symbol: "SOL" }]);
    await setPersonalWatch({ action: "remove", address: jup });
    expect(await readPersonalWatchlist(storage)).toEqual([{ address: sol, symbol: "SOL" }]);
    expect(await storage.nodesForRoom(ROOM)).toEqual([]);

    await Promise.all([postWatch(ROOM, { action: "add", address: jup }), postWatch(ROOM, { action: "remove", address: jup })]);
    const log = await storage.nodesForRoom(ROOM);
    expect(log.map(({ lamport, payload }) => [lamport, payload])).toEqual([
      [1, { action: "add", address: jup }], [2, { action: "remove", address: jup }],
    ]);
    expect(log.every((node) => verifyNode(node) === "verified")).toBe(true);
    expect(roomWatchlist(ROOM, useBond.getState().nodes[ROOM])).toEqual([]);
    await expect(postWatch("another-room", { action: "add", address: jup })).rejects.toThrow("Open a room");
    expect(await storage.nodesForRoom("another-room")).toEqual([]);
  } finally {
    useBond.setState(saved);
  }
});

it("ignores corrupt personal entries on reload and preserves valid order", async () => {
  const storage = new MemoryStorage();
  await storage.setItem(PERSONAL_WATCHLIST_KEY, [null, { address: jup, symbol: " JUP " }, { address: "bad" }, { address: jup }, { address: sol, symbol: "SOL" }]);
  expect(await readPersonalWatchlist(storage)).toEqual([{ address: jup, symbol: "JUP" }, { address: sol, symbol: "SOL" }]);
});
jest.mock("@/protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
