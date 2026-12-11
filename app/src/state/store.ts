// The Bond app engine: a zustand store tying identity, the append-only log, the agent
// bridges and thread routing together. Local-first: a node is written and shown
// immediately, agents stream their replies in-thread. See DESIGN.md sec 6 and 9.
import { create } from "zustand";
import { ulid } from "ulidx";
import type { BondNode, Identity } from "../model/node";
import { isType, type PayloadMap, type TypedNode } from "../model/messages";
import { isCallNodePayload, type CallNodePayload } from "../model/call";
import { isSafetyCardPayload, type SafetyCardPayload } from "../model/safety-card";
import { isTokenCardPayload, type TokenCardSnapshot } from "../model/token-card";
import { isStockCardPayload, type StockCardPayload } from "../model/stock-card";
import type {
  AdapterKind,
  GatewayAdapter,
  GatewayCapabilities,
  GatewayConfig,
} from "../bridge/adapter";
import type { Membership } from "../rooms/roles";
import { withScoutProfile } from "../rooms/scout";
import { makeAdapter } from "../bridge/registry";
import { createStorage, type Storage } from "../store";
import { presentableOnRead } from "../store/guard";
import { loadOrCreateIdentity } from "../identity/storage";
import { makeNode } from "../model/factory";
import { nextLamport } from "../model/thread";
import { branchToLeaf, createSignedNode, maxLamport } from "./engine";
import { agentMentions, threadToChatMessages } from "../rooms/routing";
import {
  BOND_AGENT_DID,
  BOND_AGENT_HANDLE,
  agentDidForHandle,
  handleProblem,
  normalizeHandle,
  normalizeJob,
  normalizePersona,
  systemPromptFor,
  typedMentions,
  uniqueAgentName,
  type AgentProfile,
} from "../rooms/agents";
import type { SyncClient } from "../sync/client";
import { useSkills } from "../skills/registry";
import { signBytes } from "../identity/keys";
import { base64urlnopad } from "@scure/base";
import { bondGatewayBaseUrl, getStreamingFetch, isBondBridge } from "../bridge/net";
import { loadBridges, saveBridges, type StoredBridge } from "../bridge/storage";
import { approveSigning } from "../protection/signing";
import { invalidateSession, sessionToken } from "../bridge/session";
import { useWallet } from "../solana/store";
import { loadBinding, type WalletBinding } from "../solana/binding";
import { readPnlToShare } from "../market/pnl/share";
import { acceptInvite, createInvite, registerSkrRoom, type IssuedInvite } from "../rooms/invite-api";
import type { RoomInviteLink } from "../rooms/invite-links";
import { mergeInviteRoster } from "../rooms/invite-roster";
import { scoutMembership, type MarketRoomPreset } from "../rooms/market-room";
import { isWatchPayload, type WatchedToken, type WatchPayload } from "../model/watch";
import { digestWatchEdits } from "../market/room-watchlist";
import { PERSONAL_WATCHLIST_KEY, readPersonalWatchlist, updatePersonalWatchlist } from "../market/personal-watchlist";
import type { SettlePayload } from "../model/settle";
import type { FiatPayment } from "../settle/payments";
import { DEFAULT_FIAT_PREFERENCE, isFiatPreference, type FiatPreference } from "../settings/fiat-currency";
import { DEFAULT_TRANSACTION_CLUSTER, isTransactionCluster, type TransactionCluster } from "../solana/transaction-network";

const SYSTEM_PROMPT =
  "You are an agent inside Bond, a messaging app where humans and agents share a room. " +
  "You are replying within a thread. Be concise, direct and useful.";

const KEY_ROOMS = "bond.rooms";
const KEY_MEMBERS = "bond.members";
const KEY_AGENTS = "bond.agents";
const KEY_RUNS = "bond.monthlyRuns";
const KEY_CALL_CLUSTER = "bond.callCluster";
const KEY_TRANSACTION_CLUSTER = "bond.transactionCluster";
const KEY_FIAT_PREFERENCE = "bond.fiatCurrency";

// The gateway URL and model are public build-time values. No credential is inlined: the app
// authenticates with a short-lived device session minted from its did:key (bridge/session.ts),
// so the bundle carries no secret to extract.
function defaultBondConfig(): GatewayConfig {
  const baseUrl = bondGatewayBaseUrl();
  return {
    baseUrl,
    model: process.env.EXPO_PUBLIC_BOND_MODEL,
    getToken: (opts) => bondSessionToken(baseUrl, opts?.refresh),
  };
}

// The current device-session token for the Bond gateway, signed by this device's did:key.
async function bondSessionToken(baseUrl: string, refresh = false): Promise<string | undefined> {
  if (refresh) invalidateSession();
  const { identity, secretKey } = useBond.getState();
  return sessionToken(baseUrl, identity && secretKey ? { did: identity.did, secretKey } : null);
}

// A skill claim carries a wallet-ownership proof (F14 HIGH): the device did:key signs a fresh
// server challenge over the skill id, the purchase signature and the paying wallet, and a
// one-time wallet-signed binding ties that did:key to the paying wallet. The server rebuilds
// the message and verifies both signatures against the on-chain payer, so naming the payer is
// not enough to unlock a skill.
interface SkillClaimWire {
  id: string;
  signature: string;
  buyer: string;
  proof: { challenge: string; did: string; didSig: string; binding: WalletBinding };
}

// The exact bytes the server rebuilds and verifies against the device did:key. Must match
// server/src/agent/skills.ts claimMessageBytes.
function skillClaimMessage(id: string, txSignature: string, buyer: string, challenge: string): Uint8Array {
  return new TextEncoder().encode(
    [
      "Bond skill claim v1",
      `skill: ${id}`,
      `tx: ${txSignature}`,
      `buyer: ${buyer}`,
      `challenge: ${challenge}`,
    ].join("\n"),
  );
}

// Fetch a fresh, short-lived freshness challenge from the Bond gateway. Null on any failure,
// which makes the caller send no proof, so skills fail closed rather than unlock stale.
async function fetchSkillChallenge(): Promise<string | null> {
  try {
    const cfg = defaultBondConfig();
    const base = cfg.baseUrl.replace(/\/+$/, "");
    const token = await cfg.getToken?.();
    const res = await getStreamingFetch()(`${base}/agent/skill-challenge`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { challenge?: unknown };
    return typeof body.challenge === "string" ? body.challenge : null;
  } catch {
    return null;
  }
}

// Build each installed skill's purchase claim with a fresh wallet-ownership proof. Returns an
// empty list, so no skill unlocks, whenever ownership cannot be proven: no identity key, no
// wallet binding for this device, or no fresh challenge. The device did:key signs silently, so
// this costs no wallet prompt per turn; the wallet signed once, in the stored binding.
async function buildSkillClaims(
  identity: Identity | null,
  secretKey: Uint8Array | null,
): Promise<SkillClaimWire[]> {
  if (!identity || !secretKey) return [];
  await useSkills.getState().load().catch(() => {});
  const entitlements = Object.values(useSkills.getState().entitlements);
  if (entitlements.length === 0) return [];
  await useWallet.getState().loadStoredBinding(identity.did).catch(() => {});
  const binding = useWallet.getState().binding;
  if (!binding || binding.did !== identity.did) return [];
  const challenge = await fetchSkillChallenge();
  if (!challenge) return [];
  const claims: SkillClaimWire[] = [];
  for (const e of entitlements) {
    // Only a purchase paid by the bound wallet can be proven, so skip any other.
    if (e.buyer !== binding.walletAddress) continue;
    const didSig = base64urlnopad.encode(
      signBytes(skillClaimMessage(e.skillId, e.signature, e.buyer, challenge), secretKey),
    );
    claims.push({
      id: e.skillId,
      signature: e.signature,
      buyer: e.buyer,
      proof: { challenge, did: identity.did, didSig, binding },
    });
  }
  return claims;
}

// Live /sync sockets, keyed by room. Kept outside the zustand state because a socket is not
// serializable render state: it is wiring. Sync is additive and local-first, so a room with
// no entry here still works entirely from the local log. See src/sync/client.ts.
const syncClients = new Map<string, SyncClient>();
const watchWrites = new Map<string, Promise<BondNode>>();
let personalWatchWrite = Promise.resolve();
let roomWrite = Promise.resolve();

function queueRoomWrite<T>(save: () => Promise<T>): Promise<T> {
  const write = roomWrite.then(save);
  roomWrite = write.then(() => undefined, () => undefined);
  return write;
}

// Relay a locally created node to the room's peers, when a socket is open. A no-op when sync
// is off or the room has no client, so every call site stays a one-liner that is safe with
// sync disabled.
function broadcastNode(roomId: string, node: BondNode): void {
  syncClients.get(roomId)?.broadcast(node);
}

async function appendRoomNode(storage: Storage, node: BondNode) {
  await storage.append(node);
  useBond.setState((s) => {
    const nodes = s.nodes[node.roomId] ?? [];
    return nodes.some((n) => n.id === node.id) ? s : { nodes: { ...s.nodes, [node.roomId]: [...nodes, node] } };
  });
  broadcastNode(node.roomId, node);
}

// Load the SPL transaction builder only when the user opens a payment action.
function payments(): typeof import("../settle/payments") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("../settle/payments");
}

export interface Room {
  id: string;
  title: string;
  createdAt: string;
  skrOnly?: true;
  /** The original owner lets a preset rebuild its initial roster without inheriting a new device key. */
  marketPreset?: { kind: MarketRoomPreset; owner: Identity };
}

export interface Bridge {
  id: string;
  kind: AdapterKind;
  displayName: string;
  config: GatewayConfig;
  capabilities?: GatewayCapabilities;
  status: "connecting" | "connected" | "error";
  error?: string;
  adapter: GatewayAdapter;
}

// A live, read-only view of SKR on Solana mainnet: the connected wallet's SKR balance and
// the price of one SKR in USDC. SKR never moves and nothing is signed against it; this only
// reads mainnet, the same class as the Jupiter quote the Wallet screen shows. The market uses
// isHolder to gate a bounded, creator-set discount on the devnet-USDC skill price.
export interface SkrTouchpointState {
  balanceUi: string;
  priceInUsdc: number;
  isHolder: boolean;
  loading: boolean;
  error: string | null;
}
export interface BondState {
  ready: boolean;
  identity: Identity | null;
  secretKey: Uint8Array | null;
  assurance: "device" | "web" | null;
  storage: Storage | null;
  rooms: Room[];
  members: Record<string, Membership[]>;
  nodes: Record<string, BondNode[]>;
  bridges: Bridge[];
  /** The agents you have created, by did. Each has a unique @handle and a persona and can be
   *  brought into any room. The built-in Bond assistant is listed here too. */
  agents: Record<string, AgentProfile>;
  /** nodeId -> true while an agent reply is still streaming into it. */
  streaming: Record<string, boolean>;
  monthlyRuns: number;
  onboarded: boolean;
  /** Calls may retain an older call-only preference until a transaction network is saved. */
  callCluster: TransactionCluster;
  transactionCluster: TransactionCluster;
  fiatCurrency: FiatPreference;
  /** Live, read-only SKR mainnet view. Null before the first read. */
  skr: SkrTouchpointState | null;
  personalWatchlist: WatchedToken[];

  init: () => Promise<void>;
  completeOnboarding: () => Promise<void>;
  createRoom: (title: string, options?: { skrOnly?: boolean } | MarketRoomPreset) => Promise<Room>;
  inviteToRoom: (roomId: string, maxUses: number) => Promise<IssuedInvite>;
  joinRoom: (link: RoomInviteLink) => Promise<Room>;
  postText: (
    roomId: string,
    parentId: string | null,
    body: string,
    mentions?: string[],
    options?: { tokenCard?: TokenCardSnapshot; waitForReplies?: boolean; connectRoom?: boolean },
  ) => Promise<BondNode>;
  sharePnl: (roomId: string, parentId: string | null, signal?: AbortSignal) => Promise<BondNode>;
  postCall: (payload: CallNodePayload, parentId?: string) => Promise<BondNode<CallNodePayload>>;
  postStockCard: (roomId: string, quote: StockCardPayload) => Promise<BondNode<StockCardPayload>>;
  setTransactionCluster: (cluster: TransactionCluster) => Promise<void>;
  setFiatCurrency: (currency: FiatPreference) => Promise<void>;
  postSafetyCard: (roomId: string, snapshot: SafetyCardPayload) => Promise<BondNode<SafetyCardPayload>>;
  connectBridge: (
    kind: AdapterKind,
    config: GatewayConfig,
    displayName?: string,
    restoredId?: string,
  ) => Promise<Bridge>;
  /** Create a new agent on a bridge, with a unique @handle and an optional persona, and add it
   *  to a room with an optional job there. Throws with a readable reason on a bad handle. */
  createAgent: (
    roomId: string,
    bridge: Bridge,
    input: { displayName: string; handle: string; persona?: string; job?: string },
  ) => Promise<Membership>;
  /** Bring one of your agents into another room by its @handle. Same did, name and persona;
   *  the job is per room. Throws when the handle is unknown or the agent is already there. */
  importAgent: (roomId: string, handle: string, job?: string) => Promise<Membership>;
  /** Set or clear an agent's persona. It applies in every room the agent is in. */
  updateAgentPersona: (did: string, persona: string) => Promise<void>;
  /** Set or clear an agent member's standing job in one room. */
  updateAgentJob: (roomId: string, did: string, job: string) => Promise<void>;
  runAgentTurn: (roomId: string, mentionNodeId: string, agent: Membership) => Promise<void>;
  postSettle: (roomId: string, parentId: string | null, bill: SettlePayload) => Promise<BondNode>;
  sendPayment: (
    roomId: string,
    parentId: string | null,
    toAddress: string,
    uiAmount: string,
    memo?: string,
    details?: FiatPayment,
  ) => Promise<BondNode>;
  /** Read the connected wallet's SKR balance and a live SKR price from mainnet. Read-only:
   *  no SKR moves and nothing is signed. Pass null to refresh the price with no balance. */
  refreshSkr: (ownerAddress: string | null) => Promise<void>;
  setPersonalWatch: (change: WatchPayload) => Promise<void>;
  postWatch: (roomId: string, change: WatchPayload) => Promise<BondNode>;
  /** Open the live /sync socket for a room so humans and agents on other devices become peers
   *  in the same room. Additive and local-first: if sync is unavailable or the socket fails,
   *  the room still works entirely from the local log. Returns true if this call started a client. */
  openRoomSync: (roomId: string) => Promise<boolean>;
  /** Close a room's /sync socket. Called when the room screen unmounts. */
  closeRoomSync: (roomId: string) => void;
}

function selfMembership(id: Identity, joinedAt = new Date().toISOString()): Membership {
  return {
    did: id.did,
    displayName: id.displayName,
    kind: "human",
    role: "owner",
    joinedAt,
  };
}

function defaultAgentMemberships(joinedAt: string): Membership[] {
  const bond = bondAgentProfile();
  return [membershipFor(bond, bond.displayName, undefined, joinedAt), scoutMembership(joinedAt)];
}

function initialRoomMembers(identity: Identity, room: Room): Membership[] {
  return [selfMembership(identity, room.createdAt), ...defaultAgentMemberships(room.createdAt)];
}

function bondAgentProfile(): AgentProfile {
  return {
    did: BOND_AGENT_DID,
    handle: BOND_AGENT_HANDLE,
    displayName: "Bond",
    bridgeId: "bond",
    createdAt: new Date(0).toISOString(),
  };
}

/** A room membership for one of your agents. */
function membershipFor(profile: AgentProfile, displayName: string, job?: string, joinedAt = new Date().toISOString()): Membership {
  const mem: Membership = {
    did: profile.did,
    displayName,
    kind: "agent",
    role: "agent",
    joinedAt,
    bridgeId: profile.bridgeId,
    handle: profile.handle,
  };
  const j = normalizeJob(job);
  if (j) mem.job = j;
  return mem;
}

/** Older rooms stored the built-in agent without a handle. Give it @bond so it can be typed. */
function withBondHandle(members: Record<string, Membership[]>): Record<string, Membership[]> {
  const out: Record<string, Membership[]> = {};
  for (const [room, list] of Object.entries(members)) {
    out[room] = list.map((m) =>
      m.did === BOND_AGENT_DID && !m.handle ? { ...m, handle: BOND_AGENT_HANDLE } : m,
    );
  }
  return out;
}
export const useBond = create<BondState>((set, get) => ({
  ready: false,
  identity: null,
  secretKey: null,
  assurance: null,
  storage: null,
  rooms: [],
  members: {},
  nodes: {},
  bridges: [],
  agents: {},
  streaming: {},
  monthlyRuns: 0,
  onboarded: false,
  callCluster: DEFAULT_TRANSACTION_CLUSTER,
  transactionCluster: DEFAULT_TRANSACTION_CLUSTER,
  fiatCurrency: DEFAULT_FIAT_PREFERENCE,
  skr: null,
  personalWatchlist: [],

  init: async () => {
    if (get().ready) return;
    const stored = await loadOrCreateIdentity();
    const storage = createStorage();
    const rooms = (await storage.getItem<Room[]>(KEY_ROOMS)) ?? [];
    const members = withBondHandle(
      (await storage.getItem<Record<string, Membership[]>>(KEY_MEMBERS)) ?? {},
    );
    const agents = withScoutProfile({
      [BOND_AGENT_DID]: bondAgentProfile(),
      ...((await storage.getItem<Record<string, AgentProfile>>(KEY_AGENTS)) ?? {}),
    });
    const monthlyRuns = (await storage.getItem<number>(KEY_RUNS)) ?? 0;
    const onboarded = (await storage.getItem<boolean>("bond.onboarded")) ?? false;
    const [savedCluster, savedCallCluster, savedFiat] = await Promise.all([
      storage.getItem(KEY_TRANSACTION_CLUSTER), storage.getItem(KEY_CALL_CLUSTER), storage.getItem(KEY_FIAT_PREFERENCE),
    ]);
    const transactionCluster = isTransactionCluster(savedCluster) ? savedCluster : DEFAULT_TRANSACTION_CLUSTER;
    const personalWatchlist = await readPersonalWatchlist(storage);
    const nodes: Record<string, BondNode[]> = {};
    for (const room of rooms) {
      if (room.marketPreset && !members[room.id]) members[room.id] = initialRoomMembers(room.marketPreset.owner, room);
      nodes[room.id] = await storage.nodesForRoom(room.id);
    }

    const saved = await loadBridges(storage);
    const bond = makeAdapter("bond");
    const config = defaultBondConfig();
    const bondBridge: Bridge = {
      id: "bond",
      kind: "bond",
      displayName: "Bond gateway",
      config,
      status: "connecting",
      adapter: bond,
    };
    set({
      identity: stored.identity,
      secretKey: stored.secretKey,
      assurance: stored.assurance,
      storage,
      rooms,
      members,
      agents,
      nodes,
      monthlyRuns,
      onboarded,
      callCluster: !isTransactionCluster(savedCluster) && isTransactionCluster(savedCallCluster) ? savedCallCluster : transactionCluster,
      transactionCluster,
      fiatCurrency: isFiatPreference(savedFiat) ? savedFiat : DEFAULT_FIAT_PREFERENCE,
      personalWatchlist,
      bridges: [bondBridge],
      ready: true,
    });
    for (const sb of saved) void get().connectBridge(sb.kind, sb.config, sb.displayName, sb.id);
    try {
      const caps = await bond.connect(config);
      set((s) => ({
        bridges: s.bridges.map((b) =>
          b.id === "bond" ? { ...b, status: "connected", capabilities: caps } : b,
        ),
      }));
    } catch (e) {
      set((s) => ({
        bridges: s.bridges.map((b) =>
          b.id === "bond"
            ? { ...b, status: "error", error: String((e as Error)?.message ?? e) }
            : b,
        ),
      }));
    }
  },
  createRoom: (title, options) => queueRoomWrite(async () => {
    const { identity, storage, rooms } = get();
    if (!identity || !storage) throw new Error("Bond is not ready");
    const marketPreset = typeof options === "string" ? options : undefined;
    const skrOnly = typeof options === "object" && options.skrOnly;
    const existing = marketPreset && rooms.find((room) =>
      room.marketPreset?.kind === marketPreset && room.marketPreset.owner.did === identity.did);
    if (existing) return existing;
    const room: Room = {
      id: ulid(),
      title: title.trim() || "New room",
      createdAt: new Date().toISOString(),
      ...(skrOnly ? { skrOnly: true } : {}),
      ...(marketPreset ? { marketPreset: { kind: marketPreset, owner: identity } } : {}),
    };
    if (room.skrOnly) await registerSkrRoom(defaultBondConfig(), room);
    // The preset reconstructs its initial roster on launch. One write commits the room
    // and its Scout membership together before either is exposed to the UI.
    if (marketPreset) await storage.setItem(KEY_ROOMS, [room, ...rooms]);
    set((s) => ({
      rooms: [room, ...s.rooms],
      members: { ...s.members, [room.id]: initialRoomMembers(identity, room) },
      nodes: { ...s.nodes, [room.id]: [] },
    }));
    if (!marketPreset) {
      await storage.setItem(KEY_ROOMS, get().rooms);
      await storage.setItem(KEY_MEMBERS, get().members);
    }
    return room;
  }),

  inviteToRoom: async (roomId, maxUses) => {
    const { rooms, members, identity } = get();
    const room = rooms.find((r) => r.id === roomId);
    if (!room || !identity || !members[roomId]?.some((m) => m.did === identity.did && m.role === "owner")) {
      throw new Error("Only the room owner can share an invite.");
    }
    const binding = await loadBinding(identity.did).catch(() => null);
    return createInvite(defaultBondConfig(), room, maxUses, binding);
  },

  joinRoom: async (link) => {
    const { identity, storage } = get();
    if (!identity || !storage) throw new Error("Wait for your device identity and try again.");
    const binding = await loadBinding(identity.did).catch(() => null);
    const { room, ownerDid } = await acceptInvite(defaultBondConfig(), link, binding);
    return queueRoomWrite(async () => {
      const self = selfMembership(identity);
      const roster: Membership[] = [self, ...defaultAgentMemberships(self.joinedAt)];
      if (ownerDid !== self.did) {
        self.role = "member";
        roster.unshift({ did: ownerDid, displayName: "Room owner", kind: "human", role: "owner", joinedAt: room.createdAt });
      }
      set((s) => ({
        rooms: s.rooms.some((r) => r.id === room.id) ? s.rooms : [room, ...s.rooms],
        members: { ...s.members, [room.id]: s.members[room.id] ?? roster },
      }));
      // Persist membership before making the room visible at next launch. Repeat both writes
      // on retry in case local storage failed after the server admitted this device.
      await storage.setItem(KEY_MEMBERS, get().members);
      await storage.setItem(KEY_ROOMS, get().rooms);
      return room;
    });
  },

  postText: async (roomId, parentId, body, mentions, { tokenCard, waitForReplies = true, connectRoom = false } = {}) => {
    const { identity, secretKey, storage } = get();
    if (!identity || !secretKey || !storage) throw new Error("Bond is not ready");
    if (tokenCard && !isTokenCardPayload(tokenCard)) throw new Error("Refresh the token quote and try again.");
    await approveSigning("sign this room message");
    const roomNodes = get().nodes[roomId] ?? [];
    const lamport = nextLamport(maxLamport(roomNodes));
    // Agents addressed by chip or by typing @handle / @Name. Folded into the signed node so every
    // device sees who was addressed, and only those agents reply.
    const roomMembers = get().members[roomId] ?? [];
    const merged = [...new Set([...(mentions ?? []), ...typedMentions(body, roomMembers)])];
    const base = { roomId, parentId, author: identity, lamport };
    const text = { body, mentions: merged.length ? merged : mentions };
    const node = tokenCard
      ? createSignedNode({ ...base, type: "token_card", payload: { ...tokenCard, ...text } }, secretKey)
      : createSignedNode({ ...base, type: "text", payload: text }, secretKey);
    await storage.append(node);
    set((s) => ({ nodes: { ...s.nodes, [roomId]: [...(s.nodes[roomId] ?? []), node] } }));
    // Sharing from outside the room needs a client to queue the already-saved node for peers.
    if (connectRoom) await get().openRoomSync(roomId).catch(() => undefined);
    broadcastNode(roomId, node);
    const agents = agentMentions(node, roomMembers);
    const replies = agents.map((a) => get().runAgentTurn(roomId, node.id, a));
    // A composer acknowledges a post once it is stored. A later agent failure must
    // not leave that same message sitting in the draft for a second send.
    if (waitForReplies) await Promise.all(replies);
    else void Promise.allSettled(replies);
    return node;
  },

  postCall: async (payload, parentId) => {
    const { identity, secretKey, storage, rooms, nodes } = get();
    if (!identity || !secretKey || !storage) throw new Error("Wait for Bond to be ready and try again.");
    if (!isCallNodePayload(payload) || payload.call.did !== identity.did) throw new Error("This call does not belong to your device.");
    const roomId = payload.call.room;
    if (!rooms.some((room) => room.id === roomId)) throw new Error("Open a room on this device before posting a call.");
    const roomNodes = nodes[roomId] ?? [];
    const existing = roomNodes.find((node): node is TypedNode<"call"> => isType(node, "call") && node.author?.did === identity.did
      && node.payload.signature === payload.signature && node.payload.cluster === payload.cluster);
    if (existing) return existing;
    const parent = roomNodes.find((node) => node.id === parentId && isType(node, "token_card") && node.payload.address === payload.call.token);
    const node = createSignedNode({ roomId, parentId: parent?.id ?? null, author: identity,
      type: "call", payload, lamport: nextLamport(maxLamport(roomNodes)) }, secretKey);
    try {
      await storage.append(node);
    } catch {
      throw new Error("The wallet sent the call. Retry saving its receipt to the room.");
    }
    set((s) => ({ nodes: { ...s.nodes, [roomId]: [...(s.nodes[roomId] ?? []), node] } }));
    broadcastNode(roomId, node);
    return node;
  },

  setTransactionCluster: async (cluster) => {
    const { storage } = get();
    if (!storage || !isTransactionCluster(cluster)) throw new Error("Could not save the network. Try again.");
    await storage.setItem(KEY_TRANSACTION_CLUSTER, cluster);
    set({ transactionCluster: cluster, callCluster: cluster });
  },

  setFiatCurrency: async (currency) => {
    const { storage } = get();
    if (!storage || !isFiatPreference(currency)) throw new Error("Could not save the currency. Try again.");
    await storage.setItem(KEY_FIAT_PREFERENCE, currency);
    set({ fiatCurrency: currency });
  },

  sharePnl: async (roomId, parentId, signal) => {
    const { identity, secretKey, storage } = get();
    if (!identity || !secretKey || !storage) throw new Error("Wait for Bond to finish opening.");
    const isMember = () => get().members[roomId]?.some((member) => member.did === identity.did && member.kind === "human");
    if (!isMember()) throw new Error("Join the room to share your PnL.");

    await approveSigning("share your wallet PnL with this room");
    if (signal?.aborted) throw new Error("PnL sharing was cancelled.");
    const payload = await readPnlToShare({ did: identity.did, secretKey }, signal);
    const state = get();
    if (signal?.aborted || state.identity?.did !== identity.did || state.storage !== storage || !isMember()) {
      throw new Error("Reopen the room to share your PnL.");
    }
    const node = createSignedNode({
      roomId, parentId, author: identity, type: "pnl_card", payload,
      lamport: nextLamport(maxLamport(state.nodes[roomId] ?? [])),
    }, secretKey);
    if (!presentableOnRead(node)) throw new Error("Could not verify your wallet binding. Open Wallet and try again.");
    await storage.append(node);
    set((s) => {
      const roomNodes = s.nodes[roomId] ?? [];
      // A sync read may already have picked up the persisted node.
      if (roomNodes.some(({ id }) => id === node.id)) return s;
      return { nodes: { ...s.nodes, [roomId]: [...roomNodes, node] } };
    });
    broadcastNode(roomId, node);
    return node;
  },

  postSafetyCard: async (roomId, snapshot) => {
    const { identity, secretKey, storage, rooms } = get();
    if (identity?.kind !== "human" || !secretKey || !storage) throw new Error("Wait for Bond to finish loading and try again.");
    if (!rooms.some(({ id }) => id === roomId)) throw new Error("That room is no longer on this device. Pick another room.");
    if (!isSafetyCardPayload(snapshot)) throw new Error("Refresh the safety check and try again.");
    await approveSigning("share this safety check with the room");
    const { nodes } = get();
    const node = createSignedNode({
      roomId, parentId: null, author: identity, type: "safety_card", payload: snapshot,
      lamport: nextLamport(maxLamport(nodes[roomId] ?? [])),
    }, secretKey);
    await storage.append(node);
    set((s) => ({ nodes: { ...s.nodes, [roomId]: [...(s.nodes[roomId] ?? []), node] } }));
    await get().openRoomSync(roomId).catch(() => undefined);
    broadcastNode(roomId, node);
    return node;
  },

  connectBridge: async (kind, config, displayName, restoredId) => {
    const adapter = makeAdapter(kind);
    const id = kind === "bond" ? "bond" : restoredId ?? `${kind}-${ulid()}`;
    const bridge: Bridge = {
      id,
      kind,
      displayName: displayName ?? adapter.displayName,
      config,
      status: "connecting",
      adapter,
    };
    set((s) => ({ bridges: [...s.bridges.filter((b) => b.id !== id), bridge] }));
    try {
      if (!isBondBridge(config.baseUrl)) throw new Error("Open a bridge on your Bond server.");
      const caps = await adapter.connect(config);
      set((s) => ({
        bridges: s.bridges.map((b) =>
          b.id === id ? { ...b, status: "connected", capabilities: caps } : b,
        ),
      }));
    } catch (e) {
      set((s) => ({
        bridges: s.bridges.map((b) =>
          b.id === id
            ? { ...b, status: "error", error: String((e as Error)?.message ?? e) }
            : b,
        ),
      }));
    }
    const storage = get().storage;
    if (storage && !restoredId && kind !== "bond") {
      const persistable: StoredBridge[] = get()
        .bridges.filter((b) => b.kind !== "bond")
        .map((b) => ({ id: b.id, kind: b.kind, displayName: b.displayName, config: b.config }));
      await saveBridges(storage, persistable);
    }
    return get().bridges.find((b) => b.id === id) as Bridge;
  },

  createAgent: async (roomId, bridge, input) => {
    const storage = get().storage;
    const handle = normalizeHandle(input.handle);
    const current = get().members[roomId] ?? [];
    if (current.some((member) => member.handle === handle)) throw new Error(`@${handle} is already in this room.`);
    const problem = handleProblem(
      handle,
      Object.values(get().agents).map((a) => a.handle),
    );
    if (problem) throw new Error(problem);
    const displayName = uniqueAgentName(input.displayName, current);
    const profile: AgentProfile = {
      did: agentDidForHandle(handle),
      handle,
      displayName,
      bridgeId: bridge.id,
      createdAt: new Date().toISOString(),
    };
    const persona = normalizePersona(input.persona);
    if (persona) profile.persona = persona;
    const mem = membershipFor(profile, displayName, input.job);
    set((s) => ({
      agents: { ...s.agents, [profile.did]: profile },
      members: { ...s.members, [roomId]: [...(s.members[roomId] ?? []), mem] },
    }));
    if (storage) {
      await storage.setItem(KEY_AGENTS, get().agents);
      await storage.setItem(KEY_MEMBERS, get().members);
    }
    return mem;
  },
  importAgent: async (roomId, handleInput, job) => {
    const storage = get().storage;
    const handle = normalizeHandle(handleInput);
    const profile = Object.values(get().agents).find((a) => a.handle === handle);
    if (!profile) throw new Error(`You have no agent called @${handle || "?"}.`);
    const current = get().members[roomId] ?? [];
    if (current.some((m) => m.did === profile.did || m.handle === handle)) {
      throw new Error(`@${handle} is already in this room.`);
    }
    const mem = membershipFor(profile, uniqueAgentName(profile.displayName, current), job);
    set((s) => ({ members: { ...s.members, [roomId]: [...(s.members[roomId] ?? []), mem] } }));
    if (storage) await storage.setItem(KEY_MEMBERS, get().members);
    return mem;
  },
  updateAgentPersona: async (did, persona) => {
    const storage = get().storage;
    const profile = get().agents[did];
    if (!profile) return;
    const { persona: _old, ...rest } = profile;
    const p = normalizePersona(persona);
    const next: AgentProfile = p ? { ...rest, persona: p } : rest;
    set((s) => ({ agents: { ...s.agents, [did]: next } }));
    if (storage) await storage.setItem(KEY_AGENTS, get().agents);
  },
  updateAgentJob: async (roomId, did, job) => {
    const storage = get().storage;
    const normalized = normalizeJob(job);
    set((s) => ({
      members: {
        ...s.members,
        [roomId]: (s.members[roomId] ?? []).map((m) => {
          if (m.did !== did || m.kind !== "agent") return m;
          const { job: _old, ...rest } = m;
          return normalized ? { ...rest, job: normalized } : rest;
        }),
      },
    }));
    if (storage) await storage.setItem(KEY_MEMBERS, get().members);
  },

  completeOnboarding: async () => {
    const storage = get().storage;
    if (!storage) throw new Error("Bond is not ready");
    await storage.setItem("bond.onboarded", true);
    set({ onboarded: true });
  },

  runAgentTurn: async (roomId, mentionNodeId, agent) => {
    const { storage } = get();
    if (!storage) return;
    const bridge =
      get().bridges.find((b) => b.id === agent.bridgeId) ??
      get().bridges.find((b) => b.id === "bond");
    const roomNodes = get().nodes[roomId] ?? [];
    const branch = branchToLeaf(roomNodes, mentionNodeId);
    const persona = get().agents[agent.did]?.persona;
    const messages = threadToChatMessages(
      branch,
      systemPromptFor(SYSTEM_PROMPT, {
        name: agent.displayName,
        handle: agent.handle,
        persona,
        job: agent.job,
      }),
      agent.did,
    );

    const author: Identity = { did: agent.did, displayName: agent.displayName, kind: "agent" };
    const lamport = nextLamport(maxLamport(roomNodes));
    const reply = makeNode({
      roomId,
      parentId: mentionNodeId,
      author,
      type: "text",
      payload: { body: "" },
      lamport,
    });
    set((s) => ({
      nodes: { ...s.nodes, [roomId]: [...(s.nodes[roomId] ?? []), reply] },
      streaming: { ...s.streaming, [reply.id]: true },
      monthlyRuns: s.monthlyRuns + 1,
    }));

    const updateBody = (text: string) =>
      set((s) => ({
        nodes: {
          ...s.nodes,
          [roomId]: (s.nodes[roomId] ?? []).map((n) =>
            n.id === reply.id ? { ...n, payload: { body: text } } : n,
          ),
        },
      }));

    // Agent tool activity (balance, USDC transfer, swap, skills) lands as tool_call /
    // tool_result nodes nested under the reply, so the room shows what the agent did.
    const appendToolNode = async <K extends "tool_call" | "tool_result">(
      type: K,
      payload: PayloadMap[K],
    ) => {
      const lam = nextLamport(maxLamport(get().nodes[roomId] ?? []));
      const toolNode = makeNode<K>({ roomId, parentId: reply.id, author, type, payload, lamport: lam });
      await storage.append(toolNode);
      set((s) => ({ nodes: { ...s.nodes, [roomId]: [...(s.nodes[roomId] ?? []), toolNode] } }));
      broadcastNode(roomId, toolNode);
    };

    let text = "";
    if (!bridge || bridge.status === "error") {
      text = "This agent's bridge is not connected. Open Agents to connect one.";
      updateBody(text);
    } else {
      // Per-chunk inactivity timeout. A legitimate turn can run long, so there is no hard
      // total cap: instead the stream is aborted only when it goes silent for too long. The
      // signal is threaded into the adapter, which passes it to fetch, so an abort tears the
      // underlying request down. AbortController + setTimeout is used, not AbortSignal.timeout,
      // which is not guaranteed on React Native / Hermes.
      const controller = new AbortController();
      const INACTIVITY_MS = 60_000;
      let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
      let timedOut = false;
      const armInactivity = () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, INACTIVITY_MS);
      };
      // Build each installed skill's claim with a fresh wallet-ownership proof. The server
      // verifies the proof against the on-chain payer before unlocking, so a claim that only
      // names the payer (the explorer-read bypass) unlocks nothing. Fails closed to no skills.
      const skillClaims = bridge.kind === "bond" ? await buildSkillClaims(get().identity, get().secretKey) : [];
      try {
        armInactivity();
        for await (const ev of bridge.adapter.sendTurn({
          threadId: roomId,
          sessionKey: roomId,
          messages,
          signal: controller.signal,
          skills: skillClaims,
          job: agent.job,
          persona,
          agentName: agent.displayName,
          agentHandle: agent.handle,
        })) {
          armInactivity(); // every event resets the inactivity window
          if (ev.kind === "text") {
            text += ev.delta;
            updateBody(text);
          } else if (ev.kind === "tool_call") {
            await appendToolNode("tool_call", {
              callId: ev.id,
              name: ev.name,
              arguments: (ev.args ?? {}) as Record<string, unknown>,
            });
          } else if (ev.kind === "tool_result") {
            const content =
              typeof ev.result === "string"
                ? [{ type: "text" as const, text: ev.result }]
                : [{ type: "text" as const, text: JSON.stringify(ev.result) }];
            await appendToolNode("tool_result", { callId: ev.id, content, isError: ev.isError });
          } else if (ev.kind === "error") {
            text += (text ? "\n\n" : "") + `[error] ${ev.message}`;
            updateBody(text);
          }
        }
      } catch (e) {
        // A hung or aborted stream surfaces as an error in the reply. The finally below
        // stops the streaming spinner, so a dead stream never spins forever.
        const reason = timedOut
          ? "the agent stream stalled and was stopped"
          : String((e as Error)?.message ?? e);
        text += (text ? "\n\n" : "") + `[error] ${reason}`;
        updateBody(text);
      } finally {
        if (inactivityTimer) clearTimeout(inactivityTimer);
      }
    }
    const finalReply: BondNode = { ...reply, payload: { body: text } };
    await storage.append(finalReply);
    // Relay the finished reply once, with its complete body. Broadcasting the empty streaming
    // placeholder or each delta would hand a peer an unsigned node whose content then changes
    // under the same id, which the peer's gate rejects as a shadow. One final send avoids that.
    broadcastNode(roomId, finalReply);
    await storage.setItem(KEY_RUNS, get().monthlyRuns);
    set((s) => ({ streaming: { ...s.streaming, [reply.id]: false } }));
  },

  postStockCard: async (roomId, quote) => {
    const { identity, secretKey, storage, rooms } = get();
    if (!identity || !secretKey || !storage) throw new Error("Wait for Bond to finish loading and try again.");
    if (!rooms.some(({ id }) => id === roomId)) throw new Error("Choose a room on this device and try again.");
    if (!isStockCardPayload(quote)) throw new Error("Refresh the market quote and try again.");
    await approveSigning("share this stock quote with the room");
    const node = createSignedNode({
      roomId, parentId: null, author: identity, type: "stock_card", payload: quote,
      lamport: nextLamport(maxLamport(get().nodes[roomId] ?? [])),
    }, secretKey);
    await appendRoomNode(storage, node);
    return node;
  },

  postSettle: (...args) => payments().postBill(get, appendRoomNode, ...args),
  sendPayment: (...args) => payments().sendRoomPayment(get, appendRoomNode, ...args),

  // A read-only mainnet read: the connected wallet's SKR balance and the price of one SKR in
  // USDC. SKR is Seeker's mainnet SPL token and nothing here moves it or signs anything, the
  // same class as the Jupiter quote the Wallet screen shows. The heavy Solana module loads
  // lazily so this store stays cheap to import under jest and web.
  refreshSkr: async (ownerAddress) => {
    set((s) => ({
      skr: {
        balanceUi: s.skr?.balanceUi ?? "0",
        priceInUsdc: s.skr?.priceInUsdc ?? 0,
        isHolder: s.skr?.isHolder ?? false,
        loading: true,
        error: null,
      },
    }));
    try {
      const { readSkrTouchpoint } = await import("../solana/skr");
      const t = await readSkrTouchpoint(ownerAddress);
      // A read that could not get a price (0) keeps the last good one, so a listing does not
      // flip to "price unavailable" on one dropped quote. The price is display-only.
      set((s) => ({
        skr: {
          balanceUi: t.skrBalanceUi,
          priceInUsdc: t.skrPriceInUsdc > 0 ? t.skrPriceInUsdc : (s.skr?.priceInUsdc ?? 0),
          isHolder: t.isHolder,
          loading: false,
          error: null,
        },
      }));
    } catch (e) {
      set((s) => ({
        skr: {
          balanceUi: s.skr?.balanceUi ?? "0",
          priceInUsdc: s.skr?.priceInUsdc ?? 0,
          isHolder: s.skr?.isHolder ?? false,
          loading: false,
          error: String((e as Error)?.message ?? e),
        },
      }));
    }
  },

  setPersonalWatch: (change) => {
    if (!isWatchPayload(change)) return Promise.reject(new Error("Check the token and try again."));
    const write = personalWatchWrite.then(async () => {
      const { storage, personalWatchlist } = get();
      if (!storage) throw new Error("Wait for Bond to finish loading and try again.");
      const next = updatePersonalWatchlist(personalWatchlist, change);
      if (next === personalWatchlist) return;
      await storage.setItem(PERSONAL_WATCHLIST_KEY, next);
      set({ personalWatchlist: next });
    });
    personalWatchWrite = write.catch(() => undefined);
    return write;
  },

  postWatch: async (roomId, change) => {
    if (!isWatchPayload(change)) throw new Error("Check the token and try again.");
    const previous = watchWrites.get(roomId) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(async () => {
      const { identity, secretKey, storage, rooms } = get();
      if (!identity || !secretKey || !storage) throw new Error("Wait for Bond to finish loading and try again.");
      if (!rooms.some(({ id }) => id === roomId)) throw new Error("Open a room on this device and try again.");
      await approveSigning("sign this room watchlist change");
      const node = createSignedNode({
        roomId, parentId: null, author: identity, type: "watch", payload: change,
        lamport: nextLamport(maxLamport(get().nodes[roomId] ?? [])),
      }, secretKey);
      await storage.append(node);
      set((s) => ({ nodes: { ...s.nodes, [roomId]: [...(s.nodes[roomId] ?? []), node] } }));
      broadcastNode(roomId, node);
      return node;
    });
    watchWrites.set(roomId, write);
    try {
      return await write;
    } finally {
      if (watchWrites.get(roomId) === write) watchWrites.delete(roomId);
    }
  },

  openRoomSync: async (roomId) => {
    if (!roomId) return false;
    // Load on room open and register before returning so an immediate unmount can close it.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { isSyncAvailable, createSyncClient }: typeof import("../sync/client") = require("../sync/client");
    if (!isSyncAvailable() || syncClients.has(roomId)) return false;
    const cfg = defaultBondConfig();
    const client = createSyncClient({
      gatewayBaseUrl: cfg.baseUrl,
      token: undefined,
      getToken: cfg.getToken,
      roomId,
      replayWatch: true,
      digestWatchEdits: () => digestWatchEdits(roomId, get().nodes[roomId] ?? []),
      sinceLamport: async () => {
        const { storage, nodes } = get();
        const local = nodes[roomId];
        // Digests replay separately. Their timestamp-sized clock cannot acknowledge chat the phone never saw.
        if (local?.some((node) => node.type === "room_digest")) {
          return maxLamport(local.filter((node) => node.type !== "room_digest"));
        }
        return storage ? storage.maxLamport(roomId) : 0;
      },
      onMembers: async (frame) => {
        const { members, identity, storage } = get();
        const current = members[roomId];
        if (!identity || !storage || !current) return;
        const next = mergeInviteRoster(current, identity.did, frame);
        if (current === next) return;
        set({ members: { ...members, [roomId]: next } });
        await storage.setItem(KEY_MEMBERS, get().members);
      },
      onRemoteNode: async (node) => {
        const { identity, storage } = get();
        if (!storage) return;
        // Ingest through the Storage port so the verify gate runs: a tampered node is dropped,
        // an unsigned node is kept but never shown as verified. Then re-read the room so the
        // view reflects exactly what the gate accepted, re-verified, never a server assertion.
        await storage.append(node);
        const fresh = await storage.nodesForRoom(roomId);
        set((s) => ({ nodes: { ...s.nodes, [roomId]: fresh } }));
        if (node.type === "alert" && identity && node.sig && fresh.some((stored) => stored.id === node.id && stored.sig?.sig === node.sig?.sig)) {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { receiveSyncedAlert }: typeof import("../alerts/runtime") = require("../alerts/runtime");
          await receiveSyncedAlert(node, identity.did, cfg.baseUrl);
        }
      },
    });
    syncClients.set(roomId, client);
    client.start();
    return true;
  },

  closeRoomSync: (roomId) => {
    const client = syncClients.get(roomId);
    if (!client) return;
    client.stop();
    syncClients.delete(roomId);
  },
}));
