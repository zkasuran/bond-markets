import { base58 } from "@scure/base";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Text, TextInput } from "react-native";
import RoomScreen from "../../app/room/[roomId]";
import { PaySheet } from "../../components/thread/PaySheet";
import { MessageNode } from "../../components/thread/MessageNode";
import { Button } from "../../components/ui/Button";
import { generateKeypair, publicKeyToSolanaAddress } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { isType } from "../../model/messages";
import { requireAuth } from "../../protection/gate";
import { useBond } from "../../state/store";
import { createSignedNode } from "../../state/engine";
import { MemoryStorage } from "../../store/memory";
import { useWallet } from "../../solana/store";
import { USDC_DEVNET_MINT } from "../../solana/usdc-amount";
import { MEMO_PROGRAM } from "../../solana/confirm";
import { billMemo } from "../ledger";
import { MarketClientError } from "../../market/client";
import { Choice } from "../fields";
import { SettleCard } from "../SettleCard";
import fixture from "../../../../server/test/contracts/market-fiat.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ roomId: mockRoomId }), useRouter: () => ({}), useIsFocused: () => true }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ currencyCode: "CAD", decimalSeparator: "," }] }));
jest.mock("../../market/hooks", () => ({ ...jest.requireActual("../../market/hooks"), useMarketFiat: (code: string) => mockRead(code) }));
jest.mock("../../solana/usdc", () => ({ buildUsdcTransfer: jest.fn() }));
jest.mock("../../protection/gate", () => ({ requireAuth: jest.fn(async () => ({ ok: true })) }));
jest.mock("../../solana/config", () => ({ getConnection: () => ({ getParsedTransaction: mockReadTransfer }) }));

const mockRoomId = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const mockRead = jest.fn();
const mockReadTransfer = jest.fn();
const send = jest.fn();
const owner = generateKeypair();
const peer = generateKeypair();
const host = { did: owner.did, displayName: "Mira", kind: "human" as const };
const guest = { did: peer.did, displayName: "Jay", kind: "human" as const };
const recipient = publicKeyToSolanaAddress(owner.publicKey);
const guestWallet = publicKeyToSolanaAddress(peer.publicKey);
const hello = createSignedNode({ roomId: mockRoomId, parentId: null, author: guest, type: "text", payload: { body: "Here" }, lamport: 1 }, peer.secretKey);
const query = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
const roomScreen = () => <QueryClientProvider client={query}><RoomScreen /></QueryClientProvider>;
let tree: ReactTestRenderer;

const choice = (title: string) => tree.root.findAllByType(Choice).find((n) => n.props.title === title)!;
const button = (title: string) => tree.root.findAllByType(Button).find((n) => n.props.title === title)!;
function renderedText(root = tree.root) {
  return root.findAllByType(Text).flatMap(({ props }) => props.children).filter((child) => typeof child === "string").join(" ");
}
async function input(label: string, value: string) {
  const field = tree.root.findAllByType(TextInput).find((n) => n.props.accessibilityLabel === label)!;
  await act(async () => { field.props.onChangeText(value); });
}
async function tap(title: string) {
  await act(async () => { (choice(title) ?? button(title)).props.onPress(); });
}

beforeEach(async () => {
  notifyManager.setScheduler(queueMicrotask);
  mockRead.mockImplementation((currency) => ({ data: { currency, rate: currency === "INR" ? fixture.rates.inr.usdc : "1.4",
    asOf: fixture.asOf, stale: false }, refetch: jest.fn() }));
  send.mockClear().mockResolvedValue(undefined);
  useBond.setState({ ready: true, storage: new MemoryStorage(), identity: host, secretKey: owner.secretKey,
    fiatCurrency: "device", transactionCluster: "devnet",
    rooms: [{ id: mockRoomId, title: "Lunch", createdAt: fixture.asOf }], nodes: { [mockRoomId]: [hello] },
    members: { [mockRoomId]: [{ ...host, role: "owner", joinedAt: fixture.asOf }] },
    sendPayment: send, openRoomSync: async () => false });
  useWallet.setState({ connectedAddress: recipient });
  await act(async () => { tree = create(roomScreen()); });
  await act(async () => { tree.root.findAllByProps({ testID: "composer-pay" })[0].props.onPress(); });
});
afterEach(async () => {
  await act(async () => tree.unmount());
  query.clear();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

it("opens in the phone currency and sends the shown INR quote with the room payment", async () => {
  expect(choice("CAD").props.selected).toBe(true);
  for (const code of ["INR", "USD", "EUR", "GBP", "JPY", "USDC"]) expect(choice(code)).toBeDefined();
  await tap("INR");
  await input("Recipient address", guestWallet);
  await input("Amount (INR)", "500,00");
  const text = renderedText(tree.root.findByType(PaySheet));
  expect(text).toContain("5.410084");
  expect(text).toContain("2026-12-11 12:10:45");
  expectSingleMarketCredit(tree.root.findByType(PaySheet));
  expect(button("Send USDC").props.disabled).toBe(false);
  await tap("Send USDC");
  expect(send).toHaveBeenCalledWith(mockRoomId, null, guestWallet, "5.410084", undefined,
    { fiat: { amount: "500.00", currency: "INR", rate: "92.42", asOf: fixture.asOf } });
});

it("uses the saved currency for a fresh fiat quote and keeps a payment override local to that sheet", async () => {
  await tap("Close");
  await useBond.getState().setFiatCurrency("EUR");
  await act(async () => { tree.root.findAllByProps({ testID: "composer-pay" })[0].props.onPress(); });
  expect(choice("EUR").props.selected).toBe(true);
  expect(mockRead).toHaveBeenLastCalledWith("EUR");
  await tap("USD");
  expect(mockRead).toHaveBeenLastCalledWith("USD");
  expect(await useBond.getState().storage!.getItem("bond.fiatCurrency")).toBe("EUR");
  await tap("Close");
  await act(async () => { tree.root.findAllByProps({ testID: "composer-pay" })[0].props.onPress(); });
  expect(choice("EUR").props.selected).toBe(true);
});

it("blocks a direct Mainnet self-payment in the review sheet", async () => {
  await act(async () => { await useBond.getState().setTransactionCluster("mainnet-beta"); });
  await tap("USDC");
  await input("Amount (USDC)", "2");
  await input("Recipient address", recipient);
  expect(button("Send USDC").props.disabled).toBe(true);
  expect(renderedText()).toContain("Choose a recipient other than the paying wallet.");
  await act(async () => { await useBond.getState().setTransactionCluster("devnet"); });
  expect(button("Send USDC").props.disabled).toBe(false);
});

it("keeps a stale or missing rate out of the send path and supports a direct USDC transfer", async () => {
  mockRead.mockReturnValue({ data: { currency: "INR", rate: "92.42", asOf: fixture.asOf, stale: true }, refetch: jest.fn() });
  await tap("INR");
  await input("Amount (INR)", "500");
  await input("Recipient address", guestWallet);
  expect(renderedText()).toContain("Cached as of 2026-12-11 12:10:45 UTC");
  expect(button("Send USDC").props.disabled).toBe(true);
  await tap("Send USDC");
  expect(send).not.toHaveBeenCalled();
  await tap("GBP");
  expect(button("Send USDC").props.disabled).toBe(true);
  await tap("USDC");
  await input("Amount (USDC)", "0.000001");
  await tap("Send USDC");
  expect(send).toHaveBeenCalledWith(mockRoomId, null, guestWallet, "0.000001", undefined, undefined);
});

it("explains a paused fiat quote and unlocks payment when the rate returns", async () => {
  const rate = { currency: "INR", rate: "92.42", asOf: fixture.asOf, stale: false };
  mockRead.mockReturnValue({ isPaused: true, refetch: jest.fn() });
  await tap("INR");
  await input("Recipient address", guestWallet);
  await input("Amount (INR)", "500");
  expect(renderedText()).toContain("You're offline.");
  expect(renderedText()).not.toContain("Getting the");
  expect(button("Send USDC").props.disabled).toBe(true);

  mockRead.mockReturnValue({ data: rate, isPaused: true, refetch: jest.fn() });
  await act(async () => { tree.update(roomScreen()); });
  expect(renderedText()).toContain("Cached as of 2026-12-11 12:10:45 UTC");
  expect(button("Send USDC").props.disabled).toBe(true);
  await tap("Send USDC");
  expect(send).not.toHaveBeenCalled();

  mockRead.mockReturnValue({ data: rate, isPaused: false, refetch: jest.fn() });
  await act(async () => { tree.update(roomScreen()); });
  expect(renderedText()).not.toContain("You're offline.");
  expect(button("Send USDC").props.disabled).toBe(false);
  await tap("Send USDC");
  expect(send).toHaveBeenCalledWith(mockRoomId, null, guestWallet, "5.410084", undefined,
    { fiat: { amount: "500", currency: "INR", rate: "92.42", asOf: fixture.asOf } });
});

it("keeps the fiat form open with recovery copy after a rate limit or a wallet cancellation", async () => {
  const refetch = jest.fn();
  mockRead.mockReturnValue({ error: new MarketClientError("rate_limited"), isError: true, refetch });
  await tap("INR");
  await input("Recipient address", guestWallet);
  await input("Amount (INR)", "500");
  expect(renderedText()).toContain("Market data is rate limited");
  expect(button("Send USDC").props.disabled).toBe(true);
  const refresh = tree.root.findAllByProps({ testID: "pay-refresh-rate" }).find(({ props }) => typeof props.onPress === "function");
  expect(refresh).toBeDefined();
  await act(async () => refresh!.props.onPress());
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();

  await tap("USDC");
  send.mockRejectedValueOnce(new Error("Payment cancelled. Review it before trying again."));
  await tap("Send USDC");
  expect(renderedText()).toContain("Payment cancelled. Review it before trying again.");
  expect(tree.root.findAllByType(TextInput).find((item) => item.props.testID === "pay-amount-input")?.props.value).toBe("500");
  expect(send).toHaveBeenCalledTimes(1);
});

it("posts a custom split from the composer and pays the remaining fiat share from the signed card", async () => {
  await tap("Split a bill");
  await tap("INR");
  await input("Bill total (INR)", "500");
  expect(button("Request split").props.disabled).toBe(false);
  expect(choice("Jay").props.selected).toBe(true); // the peer arrived by signed room sync
  await tap("Jay");
  expect(button("Request split").props.disabled).toBe(true);
  await tap("Jay");
  await tap("Custom shares");
  await input("Mira (INR)", "100");
  await input("Jay (INR)", "100");
  expect(button("Request split").props.disabled).toBe(true);
  await input("Jay (INR)", "400");
  jest.mocked(requireAuth).mockResolvedValueOnce({ ok: false, method: "pin", trigger: "unlockKey", outcome: "cancelled" });
  await tap("Request split");
  expect(renderedText(tree.root.findByType(PaySheet))).toContain("Signing was not approved.");
  expect(useBond.getState().nodes[mockRoomId].some((n) => n.type === "settle")).toBe(false);
  await tap("Request split");
  const request = useBond.getState().nodes[mockRoomId].find((n) => n.type === "settle")!;
  expect(isType(request, "settle") && request.payload.shares.map((s) => s.amount)).toEqual(["100", "400"]);
  expect(verifyNode(request)).toBe("verified");
  const bill = tree.root.findByType(SettleCard);
  expect(renderedText(bill)).toContain("2026-12-11 12:10:45");
  expectSingleMarketCredit(bill);
  expect(button("Pay my share")).toBeUndefined();

  await act(async () => { useBond.setState({ identity: guest, secretKey: peer.secretKey }); useWallet.setState({ connectedAddress: guestWallet }); });
  await tap("Pay my share");
  await input("Your payment (INR)", "401");
  expect(button("Pay USDC").props.disabled).toBe(true);
  await input("Your payment (INR)", "100");
  await tap("Pay 1.082017 USDC");
  const details = { settleId: request.id, fiat: { currency: "INR", rate: "92.42", asOf: fixture.asOf, amount: "100" } };
  expect(send).toHaveBeenCalledWith(mockRoomId, request.id, recipient, "1.082017", undefined, details);

  const receipt = createSignedNode({ roomId: mockRoomId, parentId: request.id, author: guest, type: "payment", lamport: 3,
    payload: { ...details, cluster: "devnet", mint: USDC_DEVNET_MINT, asset: "USDC", decimals: 6, from: guestWallet,
      to: recipient, signature: base58.encode(crypto.getRandomValues(new Uint8Array(64))), status: "confirmed", amount: "1082017" } }, peer.secretKey);
  await act(async () => { useBond.setState({ nodes: { [mockRoomId]: [hello, request, receipt] } }); });
  expect(renderedText()).toContain("100 INR reported");
  expect(button("Check on Devnet")).toBeDefined();
  await tap("Pay my share");
  expect(button("Pay 3.24605 USDC").props.disabled).toBe(false);

  const final = createSignedNode({ roomId: mockRoomId, parentId: request.id, author: guest, type: "payment", lamport: 4,
    payload: { ...receipt.payload, signature: base58.encode(crypto.getRandomValues(new Uint8Array(64))), amount: "3246050",
      fiat: { ...details.fiat, amount: "300" } } }, peer.secretKey);
  await act(async () => { useBond.setState({ nodes: { [mockRoomId]: [hello, request, receipt, final] } }); });
  expect(renderedText()).toContain("Reported paid");
  expect(button("Pay my share")).toBeUndefined();
  mockReadTransfer.mockImplementation(async (signature: string) => {
    const p = signature === receipt.payload.signature ? receipt.payload : final.payload;
    const balance = (owner: string) => ({ mint: USDC_DEVNET_MINT, owner, uiTokenAmount: { amount: p.amount } });
    return {
      transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: { toBase58: () => guestWallet }, signer: true }],
        instructions: [{ programId: { toBase58: () => MEMO_PROGRAM }, parsed: billMemo(request, guest.did) }] } },
      meta: { err: null, preTokenBalances: [balance(guestWallet)], postTokenBalances: [balance(recipient)] },
    };
  });
  await tap("Check on Devnet");
  expect(mockReadTransfer).toHaveBeenCalledTimes(2);
  expect(renderedText()).toContain("Paid on Devnet");
});

it("renders one credit and the embedded rate time on a fiat payment receipt", async () => {
  const receipt = createSignedNode({ roomId: mockRoomId, parentId: null, author: guest, type: "payment", lamport: 2,
    payload: { fiat: { currency: "INR", rate: fixture.rates.inr.usdc, asOf: fixture.asOf, amount: "100" },
      cluster: "devnet", mint: USDC_DEVNET_MINT, asset: "USDC", decimals: 6, from: guestWallet, to: recipient,
      status: "proposed", amount: "1082017" },
  }, peer.secretKey);
  await act(async () => {
    tree.update(<MessageNode row={{ node: receipt, depth: 0, hiddenCount: 0 }} streaming={false}
      onReply={jest.fn()} onToggleCollapse={jest.fn()} />);
  });
  expect(renderedText()).toContain("2026-12-11 12:10:45");
  expectSingleMarketCredit(tree.root);
});
