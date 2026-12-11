// The agent directory in the store: create an agent with a @handle and persona, bring it into a
// second room by @handle (same did and persona, per-room job), and address agents by typing.
jest.mock("../../skills/registry", () => ({ useSkills: { getState: () => ({ load: async () => {}, entitlements: {} }) } }));
jest.mock("../../solana/store", () => ({ useWallet: { getState: () => ({ loadStoredBinding: async () => {} }) } }));

import { useBond, type Bridge } from "../store";
import { requireAuth } from "../../protection/gate";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
jest.mock("../../protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
import { generateKeypair } from "../../identity/keys";
import type { BondNode } from "../../model/node";
import type { SendTurnInput } from "../../bridge/adapter";
import { agentDidForHandle } from "../../rooms/agents";
import { SCOUT_PROFILE, withScoutProfile } from "../../rooms/scout";

const turns: SendTurnInput[] = [];
const bridge: Bridge = {
  id: "bond",
  kind: "bond",
  displayName: "Bond gateway",
  config: { baseUrl: "https://x/v1" },
  status: "connected",
  adapter: {
    async *sendTurn(input: SendTurnInput) {
      turns.push(input);
      yield { kind: "text", delta: "ok" } as never;
      yield { kind: "done" } as never;
    },
  } as never,
};

const kv = new Map<string, unknown>();
const log: BondNode[] = [];
const storage = {
  append: async (n: BondNode) => void log.push(n),
  appendMany: async () => {},
  nodesForRoom: async () => [],
  maxLamport: async () => 0,
  roomIds: async () => [],
  getItem: async (k: string) => kv.get(k) ?? null,
  setItem: async (k: string, v: unknown) => void kv.set(k, v),
};

beforeEach(() => {
  turns.length = 0;
  const kp = generateKeypair();
  useBond.setState({
    ready: true,
    identity: { did: kp.did, displayName: "You", kind: "human" },
    secretKey: kp.secretKey,
    storage: storage as never,
    rooms: [],
    members: {},
    nodes: {},
    bridges: [bridge],
    agents: withScoutProfile({}),
    streaming: {},
  });
});

async function twoRooms() {
  const a = await useBond.getState().createRoom("A");
  const b = await useBond.getState().createRoom("B");
  return [a.id, b.id] as const;
}

it("keeps declined room signatures out of the log and sends no agent turn", async () => {
  const [room] = await twoRooms();
  const { postText, postWatch } = useBond.getState();
  const prior = log.length;
  const denied = { ok: false, method: "pin", trigger: "unlockKey", outcome: "cancelled" } as const;
  jest.mocked(requireAuth).mockResolvedValueOnce(denied).mockResolvedValueOnce(denied);
  await expect(postText(room, null, "@bond hi")).rejects.toThrow("Signing was not approved");
  await expect(postWatch(room, { action: "add", address: "So11111111111111111111111111111111111111112" })).rejects.toThrow("Signing was not approved");
  expect(log).toHaveLength(prior);
  expect(turns).toEqual([]);
});

it("restores only Bond-hosted runtimes and keeps the id used by room members", async () => {
  const fetch = jest.fn(async () => Response.json({ data: [] }));
  setFetchImpl(fetch);
  try {
    const { connectBridge } = useBond.getState();
    const denied = await connectBridge("generic", { baseUrl: "https://other.example/v1", apiKey: "fixture" }, "Old runtime", "saved-id");
    expect(denied.status).toBe("error");
    expect(fetch).not.toHaveBeenCalled();
    const saved = await connectBridge("generic", { baseUrl: bondGatewayBaseUrl() }, "My runtime", "saved-id");
    expect(saved).toMatchObject({ id: "saved-id", status: "connected" });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    setFetchImpl(null);
  }
});

it("creates an agent with a handle and persona and saves the directory", async () => {
  const [a] = await twoRooms();
  const mem = await useBond.getState().createAgent(a, bridge, {
    displayName: "Raven",
    handle: "@Raven",
    persona: "terse pirate",
    job: "watch SOL",
  });
  expect(mem).toMatchObject({ did: "did:bond:agent:@raven", handle: "raven", job: "watch SOL" });
  expect(useBond.getState().agents[mem.did]).toMatchObject({ handle: "raven", persona: "terse pirate" });
  expect((kv.get("bond.agents") as Record<string, unknown>)[mem.did]).toBeTruthy();
});

it("rejects a taken or invalid handle", async () => {
  const [a] = await twoRooms();
  await useBond.getState().createAgent(a, bridge, { displayName: "Raven", handle: "raven" });
  await expect(useBond.getState().createAgent(a, bridge, { displayName: "R2", handle: "raven" })).rejects.toThrow(/already/);
  await expect(useBond.getState().createAgent(a, bridge, { displayName: "S2", handle: "scout" })).rejects.toThrow(/already/);
  await expect(useBond.getState().createAgent(a, bridge, { displayName: "S3", handle: "1x" })).rejects.toThrow(/letters/);
});

it("imports the same agent into another room by handle, keeping did and persona, with its own job", async () => {
  const [a, b] = await twoRooms();
  const made = await useBond.getState().createAgent(a, bridge, { displayName: "Raven", handle: "raven", persona: "terse", job: "room A job" });
  const imported = await useBond.getState().importAgent(b, "@raven", "room B job");
  expect(imported.did).toBe(made.did);
  expect(imported.job).toBe("room B job");
  await expect(useBond.getState().importAgent(b, "raven")).rejects.toThrow(/already in this room/);
  await expect(useBond.getState().importAgent(b, "ghost")).rejects.toThrow(/no agent called @ghost/);
  // A persona change applies everywhere.
  await useBond.getState().updateAgentPersona(made.did, "chatty");
  await useBond.getState().postText(b, null, "@raven hi");
  expect(turns.at(-1)).toMatchObject({ persona: "chatty", job: "room B job", agentHandle: "raven" });
});

it("only the agents addressed by typing reply, and the mention is signed into the node", async () => {
  const [a] = await twoRooms();
  const node = await useBond.getState().postText(a, null, "@scout what do you see?");
  expect(turns.map((t) => t.agentHandle)).toEqual(["scout"]);
  expect((node.payload as { mentions?: string[] }).mentions).toEqual([SCOUT_PROFILE.did]);
  turns.length = 0;
  await useBond.getState().postText(a, null, "@bond and @scout, both of you");
  expect(turns.map((t) => t.agentHandle).sort()).toEqual(["bond", "scout"]);
  turns.length = 0;
  await useBond.getState().postText(a, null, "no one is addressed");
  expect(turns).toHaveLength(0);
});

it("preserves a previous @scout on its own bridge without routing new room questions to it", async () => {
  const legacy = { ...SCOUT_PROFILE, did: agentDidForHandle("scout"), bridgeId: "other-bridge", persona: "my old agent" };
  useBond.setState({ agents: withScoutProfile({ [legacy.did]: legacy }) });
  const imported = await useBond.getState().importAgent("old-room", "scout");
  expect(imported).toMatchObject({ did: legacy.did, bridgeId: legacy.bridgeId });
  const room = await useBond.getState().createRoom("New room");
  const members = useBond.getState().members[room.id];
  expect(members.filter((m) => m.handle === "scout")).toMatchObject([{ did: SCOUT_PROFILE.did, bridgeId: "bond" }]);
  await expect(useBond.getState().importAgent(room.id, "scout")).rejects.toThrow(/already in this room/);
  await useBond.getState().postText(room.id, null, "@scout hi");
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ agentHandle: "scout", persona: undefined });
});
