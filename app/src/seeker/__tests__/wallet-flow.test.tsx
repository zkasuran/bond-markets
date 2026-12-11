import { base64, base64urlnopad } from "@scure/base";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Platform } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import challenge from "../../../../server/test/contracts/seeker-siws.json";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { Button } from "../../components/ui/Button";
import { APP_IDENTITY } from "../../constants/app-identity";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "../../identity/keys";
import { loadOrCreateIdentity, setDisplayName } from "../../identity/storage";
import { requireAuth } from "../../protection/gate";
import { useWallet } from "../../solana/store";
import { WalletConnectButton } from "../../solana/WalletConnectButton";
import { useBond } from "../../state/store";
import { VerifySeeker } from "../VerifySeeker";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("../../protection/gate", () => ({ requireAuth: jest.fn() }));
jest.mock("@solana-mobile/seeker-connect-react-native", () => ({
  SeekerConnectButton: "NativeSeekerButton",
  SeekerConnect: { configure: jest.fn(), connect: jest.fn(), disconnect: jest.fn() },
}));
const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => mockStore.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockStore.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStore.delete(key); },
}));
const mockWallet = { authorize: jest.fn(), signMessages: jest.fn() };
const mockAssociation = jest.fn();
jest.mock("@solana-mobile/mobile-wallet-adapter-protocol", () => ({
  transact: (run: (wallet: typeof mockWallet) => unknown, association?: { baseUri: string }) => {
    mockAssociation(association);
    return run(mockWallet);
  },
}));

const sdk = jest.requireMock("@solana-mobile/seeker-connect-react-native").SeekerConnect;
const wallet = generateKeypair();
const address = publicKeyToSolanaAddress(wallet.publicKey);
const address64 = base64.encode(wallet.publicKey);
const walletUri = "https://wallet.example";
const originalOS = Platform.OS;
const constants = Object.getOwnPropertyDescriptor(Platform, "constants");
let tree: TestRenderer.ReactTestRenderer;

function device(os: string, model: string) {
  (Platform as { OS: string }).OS = os;
  Object.defineProperty(Platform, "constants", { configurable: true, value: { ...Platform.constants, Model: model } });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ ok: true, trigger: "unlockKey", method: "pin", outcome: "granted" });
  mockStore.clear();
  invalidateSession();
  device("android", "Seeker");
  useWallet.setState({ available: true, connecting: false, connectedAddress: null, addressBase64: null,
    authToken: null, binding: null, error: null, walletUriBase: undefined });
  sdk.connect.mockResolvedValue({ chain: "solana:devnet", accounts: [{ address, publicKey: wallet.publicKey }],
    authToken: "seeker-session", walletUriBase: walletUri });
  mockWallet.authorize.mockResolvedValue({ accounts: [{ address: address64 }], auth_token: "devnet-session", wallet_uri_base: walletUri });
  mockWallet.signMessages.mockImplementation(async ({ addresses, payloads }) => {
    expect(addresses).toEqual([address64]);
    const message = base64.decode(payloads[0]);
    return { signed_payloads: [base64.encode(new Uint8Array([...message, ...signBytes(message, wallet.secretKey)]))] };
  });
});
afterEach(() => {
  act(() => tree?.unmount());
  (Platform as { OS: string }).OS = originalOS;
  if (constants) Object.defineProperty(Platform, "constants", constants);
  setFetchImpl(null);
});

it.each([["android", "Seeker", true], ["android", "Pixel", false], ["android", "seeker", false], ["ios", "Seeker", false]])(
  "offers Seeker Connect on %s model %s: %s", (os, model, show) => {
    device(String(os), String(model));
    act(() => { tree = TestRenderer.create(<WalletConnectButton />); });
    expect(tree.root.findByType(Button).props.title).toBe("Connect wallet");
    expect(tree.root.findAllByProps({ accessibilityLabel: "Connect with Seeker" })).toHaveLength(show ? 1 : 0);
    expect(sdk.connect).not.toHaveBeenCalled();
  });

it("binds the account from Seeker Connect then signs the server's challenge on mainnet without replacing the devnet token", async () => {
  const self = await loadOrCreateIdentity();
  const did = self.identity.did;
  useBond.setState({ identity: self.identity, secretKey: self.secretKey });
  act(() => { tree = TestRenderer.create(<WalletConnectButton />); });
  await act(async () => { await tree.root.findByProps({ accessibilityLabel: "Connect with Seeker" }).props.onPress(); });
  expect(sdk.configure).toHaveBeenCalledWith({ chain: "solana:devnet", identity: APP_IDENTITY });
  expect(sdk.connect).toHaveBeenCalledTimes(1);
  expect(sdk.disconnect).toHaveBeenCalledTimes(1);
  expect(useWallet.getState().binding).toBeNull();
  expect(useWallet.getState().connectedAddress).toBe(address);
  await act(async () => { await useWallet.getState().bindIdentity(did); });
  expect(mockWallet.authorize).toHaveBeenCalledWith({ identity: APP_IDENTITY, chain: "solana:devnet", auth_token: "seeker-session" });
  expect(mockAssociation).toHaveBeenLastCalledWith({ baseUri: walletUri });
  expect(useWallet.getState().binding).toMatchObject({ walletAddress: address, did });

  const issuer = generateKeypair();
  const publicKey = publicKeyToSolanaAddress(issuer.publicKey);
  const fields = { did, issuedAt: challenge.issuedAt, sgtMint: publicKeyToSolanaAddress(generateKeypair().publicKey), wallet: address };
  const attestation = { ...fields, sig: base64urlnopad.encode(signBytes(new TextEncoder().encode(JSON.stringify(fields)), issuer.secretKey)) };
  const bytes = new TextEncoder().encode(challenge.nonce);
  const signInResult = { address: address64, signed_message: base64.encode(bytes), signature: base64.encode(signBytes(bytes, wallet.secretKey)) };
  mockWallet.authorize.mockResolvedValueOnce({ sign_in_result: signInResult, auth_token: "mainnet-session" });
  const routes: string[] = [];
  setFetchImpl(async (url, init) => {
    const path = url.slice(bondGatewayBaseUrl().length + 1);
    if (path === "session/challenge") return Response.json({ challenge: "test-device-challenge" });
    if (path === "session") return Response.json({ token: "device-session", expiresAt: Date.now() + 3_600_000 });
    expect(init?.headers?.authorization).toBe("Bearer device-session");
    routes.push(path);
    if (path === "seeker/siws") return Response.json(challenge);
    if (path === "seeker/key") return Response.json({ publicKey });
    expect(path).toBe("seeker/verify");
    expect(JSON.parse(init!.body!)).toEqual({ nonce: challenge.nonce, did, signInResult });
    return Response.json(attestation);
  });
  const queryClient = new QueryClient();
  function Profile() {
    const identity = useBond((s) => s.identity)!;
    return <VerifySeeker identity={identity} address={address} />;
  }
  act(() => { tree.update(<QueryClientProvider client={queryClient}><Profile /></QueryClientProvider>); });
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, trigger: "unlockKey", method: "pin", outcome: "cancelled" });
  await act(async () => { await tree.root.findByType(Button).props.onPress(); });
  expect(routes).toEqual([]);
  expect(mockWallet.authorize).not.toHaveBeenCalledWith(expect.objectContaining({ sign_in_payload: challenge }));
  await act(async () => { await tree.root.findByType(Button).props.onPress(); });
  expect(mockWallet.authorize).toHaveBeenLastCalledWith({ chain: "solana:mainnet", identity: APP_IDENTITY, sign_in_payload: challenge });
  expect(mockAssociation).toHaveBeenLastCalledWith({ baseUri: walletUri });
  expect(routes).toEqual(["seeker/siws", "seeker/verify", "seeker/key"]);
  expect(useWallet.getState().authToken).toBe("devnet-session");
  expect(useBond.getState().identity?.seekerAttestation).toEqual(attestation);
  expect(JSON.stringify(tree.toJSON())).toContain('"Seeker"');
  await setDisplayName("Ada");
  expect((await loadOrCreateIdentity()).identity).toMatchObject({ displayName: "Ada", seekerAttestation: attestation });
  mockStore.set("bond.identity.seeker", JSON.stringify({ ...attestation, issuedAt: new Date(0).toISOString() }));
  expect((await loadOrCreateIdentity()).identity.seekerAttestation).toBeUndefined();
  queryClient.clear();
});
