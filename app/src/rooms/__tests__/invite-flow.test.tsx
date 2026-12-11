import TestRenderer, { act } from "react-test-renderer";
import { Share, Switch } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import { base64urlnopad } from "@scure/base";
import { CameraView } from "expo-camera";
import { SvgXml } from "react-native-svg";
import { createQrCodeSvg } from "@wallet-ui/core";
import JoinInvite from "../../app/join/[room]";
import ScanInvite from "../../app/join/index";
import RoomsScreen from "../../app/(tabs)/index";
import RoomSettings from "../../app/room/[roomId]/settings";
import { Pill } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Txt } from "../../components/ui/Text";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "../../identity/keys";
import { BINDING_CONTEXT, bindingKey, bindingMessageBytes } from "../../solana/binding";
import { MemoryStorage } from "../../store/memory";
import { useBond } from "../../state/store";
import { setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import * as sync from "../../sync/client";
import { InvitePeople } from "../InviteSheet";
import { inviteLinks, joinRoute } from "../invite-links";
import issued from "../../../../server/test/contracts/room-invite.json";
import accepted from "../../../../server/test/contracts/room-invite-accepted.json";
import holderStatus from "../../../../server/test/contracts/room-skr-holders.json";

const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockParams: Record<string, string>;
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }), useLocalSearchParams: () => mockParams, useIsFocused: () => true,
}));
jest.mock("expo-camera", () => ({ CameraView: "MockCamera", useCameraPermissions: () => [{ granted: true }] }));
jest.mock("../../solana/store", () => ({ useWallet: { getState: () => ({}) } }));
jest.mock("../../skills/registry", () => ({ useSkills: { getState: () => ({}) } }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));

const link = { roomId: issued.roomId, token: issued.token };
let tree: TestRenderer.ReactTestRenderer;
let status: number;
let answer: unknown;
let posts: { path: string; body: unknown }[];
let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  const keys = generateKeypair();
  useBond.setState({ ready: true, onboarded: true, identity: { kind: "human", displayName: "You", did: keys.did },
    secretKey: keys.secretKey, rooms: [], members: {}, storage, nodes: {} });
  jest.mocked(SecureStore.getItemAsync).mockReset().mockResolvedValue(null);
  invalidateSession();
  mockReplace.mockClear();
  mockPush.mockClear();
  mockParams = joinRoute(link).params;
  posts = [];
  status = 200;
  answer = accepted;
  setFetchImpl(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/session/challenge") return Response.json({ challenge: "test-challenge" });
    if (path === "/v1/session") return Response.json({ token: "test-device-session", expiresAt: Date.now() + 3_600_000 });
    expect(init?.headers?.authorization).toBe("Bearer test-device-session");
    expect(init?.method).toBe("POST");
    posts.push({ path, body: JSON.parse(init!.body!) });
    if (status === 201 && path.endsWith("/skr-only")) return Response.json({ roomId: path.split("/")[3], skrOnly: true }, { status });
    return Response.json(answer, { status });
  });
});
afterEach(() => {
  act(() => tree?.unmount());
  setFetchImpl(null);
  jest.restoreAllMocks();
});

function render(element: React.ReactElement) { act(() => { tree = TestRenderer.create(element); }); }
async function press(title: string) {
  const button = tree.root.findAllByType(Button).find((b) => b.props.title === title);
  expect(button).toBeDefined();
  await act(async () => { await button!.props.onPress(); });
}

it("shows the owner's live QR and shares the matching HTTPS and app links", async () => {
  const { identity } = useBond.getState();
  useBond.setState({ rooms: [accepted.room], members: { [link.roomId]: [{ ...identity!, role: "owner", joinedAt: accepted.room.createdAt }] } });
  answer = { ...issued, maxUses: 5 };
  const share = jest.spyOn(Share, "share").mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
  render(<InvitePeople room={accepted.room} />);
  await press("Invite people");
  await press("5 people");
  await press("Create invite");
  expect(posts).toEqual([{ path: `/v1/rooms/${link.roomId}/invites`, body: { title: accepted.room.title, createdAt: accepted.room.createdAt, maxUses: 5 } }]);
  const { native, web } = inviteLinks(link);
  expect(tree.root.findByType(SvgXml).props.xml).toBe(createQrCodeSvg(native));
  await press("Share link");
  await press("Share app link");
  expect(share.mock.calls).toEqual([[{ message: web }], [{ message: native }]]);
});

it("a scanner burst opens one confirmation and never accepts on sight", async () => {
  render(<ScanInvite />);
  await press("Scan invite QR");
  const scan = tree.root.findByType(CameraView).props.onBarcodeScanned;
  act(() => scan({ data: "https://example.com" }));
  expect(mockReplace).not.toHaveBeenCalled();
  act(() => { scan({ data: inviteLinks(link).native }); scan({ data: inviteLinks(link).native }); });
  expect(mockReplace.mock.calls).toEqual([[joinRoute(link)]]);
  expect(posts).toEqual([]);
});

it("confirmation admits the device as a member, persists the room and opens the canonical thread", async () => {
  render(<JoinInvite />);
  expect(posts).toEqual([]);
  await press("Join room");
  expect(posts).toEqual([{ path: `/v1/invites/${issued.token}/accept`, body: { roomId: link.roomId } }]);
  expect(await storage.getItem("bond.rooms")).toEqual([accepted.room]);
  expect((await storage.getItem<Record<string, unknown[]>>("bond.members"))![link.roomId]).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: "owner", did: accepted.ownerDid }),
    expect.objectContaining({ role: "member", did: useBond.getState().identity!.did }),
    expect.objectContaining({ role: "agent", handle: "scout", bridgeId: "bond" }),
  ]));
  expect(mockReplace).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: link.roomId } });
  await useBond.getState().joinRoom(link);
  expect(useBond.getState().rooms).toEqual([accepted.room]);
  expect(useBond.getState().members[link.roomId].filter((m) => m.handle === "scout")).toHaveLength(1);
  await expect(useBond.getState().inviteToRoom(link.roomId, 5)).rejects.toThrow(/Only the room owner/);
});

it("rejects a spent link or mismatched server room without adding or opening it", async () => {
  render(<JoinInvite />);
  status = 410;
  await press("Join room");
  expect(JSON.stringify(tree.toJSON())).toContain("Ask the owner for a new link");
  status = 200;
  answer = { ...accepted, room: { ...accepted.room, id: "01KABCDEF0123456789ABCDEFX" } };
  await press("Join room");
  expect(JSON.stringify(tree.toJSON())).toContain("invalid invite");
  expect(useBond.getState().rooms).toEqual([]);
  expect(await storage.getItem("bond.rooms")).toBeNull();
  expect(mockReplace).not.toHaveBeenCalled();
});

it("registers SKR-only access before opening a newly created room", async () => {
  render(<RoomsScreen />);
  const toggle = tree.root.findAll(({ props }) => props.testID === "new-room-toggle" && typeof props.onPress === "function")[0];
  act(() => toggle.props.onPress());
  const policy = tree.root.findByType(Switch);
  expect(policy.props.value).toBe(false);
  act(() => policy.props.onValueChange(true));
  status = 503;
  await press("Create room");
  expect(mockPush).not.toHaveBeenCalled();
  expect(await storage.getItem("bond.rooms")).toBeNull();
  status = 201;
  await press("Create room");
  const [room] = useBond.getState().rooms;
  expect(room.skrOnly).toBe(true);
  expect(posts[1]).toEqual({ path: `/v1/rooms/${room.id}/skr-only`, body: { title: room.title, createdAt: room.createdAt } });
  expect(await storage.getItem("bond.rooms")).toEqual([room]);
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: room.id } });
});

it("offers Wallet when an SKR room needs a binding and retries with the saved proof", async () => {
  render(<JoinInvite />);
  status = 403;
  answer = { code: "skr_binding_required" };
  await press("Join room");
  await press("Open Wallet");
  expect(mockPush).toHaveBeenCalledWith("/wallet");
  expect(mockReplace).not.toHaveBeenCalled();
  expect(await storage.getItem("bond.rooms")).toBeNull();

  const { identity, secretKey } = useBond.getState();
  const wallet = generateKeypair();
  const now = Date.now();
  const fields = {
    did: identity!.did, walletAddress: publicKeyToSolanaAddress(wallet.publicKey), nonce: "0123456789abcdef0123456789abcdef",
    context: BINDING_CONTEXT, version: 1, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
  };
  const message = bindingMessageBytes(fields);
  const binding = { ...fields, boundAt: fields.issuedAt, walletSignature: base64urlnopad.encode(signBytes(message, wallet.secretKey)),
    didSignature: base64urlnopad.encode(signBytes(message, secretKey!)) };
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => key === bindingKey(fields.did) ? JSON.stringify(binding) : null);
  status = 200;
  answer = { ...accepted, room: { ...accepted.room, skrOnly: true } };
  await press("Join room");
  expect(posts[1].body).toEqual({ roomId: link.roomId, binding });
  expect(await storage.getItem("bond.rooms")).toEqual([{ ...accepted.room, skrOnly: true }]);
  expect(mockReplace).toHaveBeenCalledWith({ pathname: "/room/[roomId]", params: { roomId: link.roomId } });
});

it("shows SKR holders on the verified human row and leaves unlisted members and agents unbadged", async () => {
  jest.useFakeTimers();
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const room = { ...accepted.room, skrOnly: true as const };
  const agent = { did: generateKeypair().did, displayName: "Scout", kind: "agent", role: "agent", joinedAt: room.createdAt } as const;
  useBond.setState({ rooms: [room], members: { [room.id]: [
    { did: accepted.ownerDid, displayName: "Rae", kind: "human", role: "owner", joinedAt: room.createdAt },
    { did: useBond.getState().identity!.did, displayName: "Sam", kind: "human", role: "member", joinedAt: room.createdAt },
    agent,
  ] } });
  mockParams = { roomId: room.id };
  answer = { ...holderStatus, holders: [...holderStatus.holders, agent.did] };
  try {
    render(<QueryClientProvider client={queryClient}><RoomSettings /></QueryClientProvider>);
    await act(async () => {
      await queryClient.getQueryCache().findAll({ queryKey: ["room-skr-holders"] })[0].promise;
      await jest.advanceTimersByTimeAsync(1);
    });
    expect(posts).toEqual([{ path: `/v1/rooms/${room.id}/skr-holders`, body: {} }]);
    expect(tree.root.findAllByType(Pill).some(({ props }) => props.label === "SKR holders only")).toBe(true);
    const badges = tree.root.findAllByType(Pill).filter(({ props }) => props.label === "SKR holders");
    expect(badges).toHaveLength(1);
    expect(badges[0].parent?.findAllByType(Txt).some(({ props }) => props.children === "Rae")).toBe(true);
  } finally {
    act(() => tree.unmount());
    queryClient.clear();
    jest.useRealTimers();
  }
});

it("reconnect merges newly admitted people into the persisted room roster without duplicating roles", async () => {
  const { roomId } = link;
  await useBond.getState().joinRoom(link);
  const self = useBond.getState().identity!.did;
  const next = generateKeypair().did;
  const initial = useBond.getState().members[roomId];
  const frame = { roomId, ownerDid: accepted.ownerDid, people: [self, next].map((did) => ({ did, joinedAt: accepted.room.createdAt })) };
  jest.spyOn(sync, "isSyncAvailable").mockReturnValue(true);
  const client = jest.spyOn(sync, "createSyncClient").mockImplementation((opts) => new sync.SyncClient(opts));
  jest.spyOn(sync.SyncClient.prototype, "start").mockImplementation(() => {});
  try {
    await useBond.getState().openRoomSync(roomId);
    const { onMembers } = client.mock.calls[0][0];
    await onMembers!({ ...frame, ownerDid: next });
    await onMembers!({ ...frame, people: [{ did: next, joinedAt: accepted.room.createdAt }] });
    expect(useBond.getState().members[roomId]).toBe(initial);
    await onMembers!(frame);
    await onMembers!(frame);
    const members = useBond.getState().members[roomId];
    expect(members).toEqual([...initial, expect.objectContaining({ did: next, role: "member", kind: "human" })]);
    expect(await storage.getItem("bond.members")).toEqual({ [roomId]: members });
  } finally { useBond.getState().closeRoomSync(roomId); }
});
