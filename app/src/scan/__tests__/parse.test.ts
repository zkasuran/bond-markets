import market from "../../../../server/test/contracts/market-token.json";
import pnl from "../../../../server/test/contracts/market-wallet-pnl.json";
import issued from "../../../../server/test/contracts/room-invite.json";
import { inviteLinks } from "../../rooms/invite-links";
import { USDC_DEVNET_MINT } from "../../solana/config";
import { parseScan } from "../parse";

const wallet = pnl.address;
const mint = market.token.address;
const pool = market.token.topPool.address;
const { roomId: room, token: ticket } = issued;
const join = `join/${room}?t=${ticket}`;
const pay = `solana:${wallet}`;

describe("whole QR payloads", () => {
  it.each([wallet, mint])("preserves an unclassified bare key %s", (address) => {
    expect(parseScan(address)).toEqual({ kind: "address", address });
  });

  it.each([
    [`https://geckoterminal.com/solana/tokens/${mint}`, "mint", mint],
    [`www.geckoterminal.com/solana/pools/${pool}`, "pool", pool],
    [`https://dexscreener.com/solana/${pool}?ref=scout`, "pool", pool],
    [`https://pump.fun/coin/${mint}`, "mint", mint],
    [`https://jup.ag/swap/SOL-${mint}`, "mint", mint],
    [`birdeye.so/token/${mint}?chain=solana`, "mint", mint],
    [`https://solscan.io/token/${mint}#holders`, "mint", mint],
  ])("recognizes %s", (url, kind, address) => expect(parseScan(url)).toEqual({ kind, address }));

  it.each(Object.values(inviteLinks(issued)))("reads first-party invite %#", (url) => {
    expect(parseScan(url)).toEqual({ kind: "invite", roomId: room, token: ticket });
  });

  it("preserves exact USDC, recipient and display-only text", () => {
    expect(parseScan(`${pay}?label=Caf%C3%A9+42&spl-token=${USDC_DEVNET_MINT}&amount=0.000001&message=Tea%20%26%20cake`))
      .toEqual({ kind: "pay", recipient: wallet, amount: "0.000001", splToken: USDC_DEVNET_MINT, label: "Café 42", message: "Tea & cake" });
  });

  it("keeps a native SOL request distinct from an SPL transfer and accepts missing or zero amounts", () => {
    expect(parseScan(pay)).toEqual({ kind: "pay", recipient: wallet });
    expect(parseScan(`${pay}?amount=0`)).toMatchObject({ kind: "pay", amount: "0" });
    expect(parseScan(`${pay}?amount=0.000000001`)).toMatchObject({ amount: "0.000000001" });
    expect(parseScan(`${pay}?spl-token=${mint}&amount=12.300`)).toMatchObject({ splToken: mint, amount: "12.300" });
  });

  it.each([
    null, undefined, [], {}, 42, "", "a".repeat(4096), "z".repeat(44), `${wallet}\n`, `Look at ${wallet}`,
    `javascript:https://pump.fun/coin/${mint}`, `https://pump.fun@example.org/coin/${mint}`,
    `https://evil.test/solscan.io/token/${mint}`, `https://solscan.io/token/${mint},`, `https://solscan.io/token/${mint}?cluster=devnet`,
    `solana:https://example.org/checkout`, "solana:https%3A%2F%2Fexample.org", `solana://${wallet}`, "solana:invalid",
    `${pay}?amount=2e3`, `${pay}?amount=-1`, `${pay}?amount=`, `${pay}?amount=.1`, `${pay}?amount=3.`,
    `${pay}?amount=0.0000000001`, `${pay}?spl-token=${USDC_DEVNET_MINT}&amount=0.0000001`,
    `${pay}?amount=1&amount=2`, `${pay}?spl-token=`, `${pay}?spl-token=${mint}&spl-token=${USDC_DEVNET_MINT}`,
    `${pay}?amount=18446744073709.551616&spl-token=${USDC_DEVNET_MINT}`, `${pay}?amount=${"1".repeat(256)}`,
    `${pay}?memo=onchain`, `${pay}?reference=${wallet}`, `${pay}?__proto__=test`, `${pay}?label=%ff`,
    `${pay}?label=%0a`, `${pay}?label=%E2%80%AE`, `${pay}?message=${"x".repeat(513)}`, `${pay}#receipt`,
    `https://evil.test/${join}`, `http://bond.zkasuran.dev/${join}`, `https://bond.zkasuran.dev.evil.test/${join}`,
    `bondmarkets://join/bad?t=x`, `bondmarkets://join/${room}?t=`, `bondmarkets://join/${room}?t=wrong.signature`, `bondmarkets://${join}&t=other`,
    `bondmarkets://join/${room}?t=abc%2Fdef`, `bondmarkets://${join}#more`, `bondmarkets://join/${room}/../${room}?t=x`,
  ])("rejects malformed or unsupported input %#", (raw) => expect(parseScan(raw)).toBeNull());
});
