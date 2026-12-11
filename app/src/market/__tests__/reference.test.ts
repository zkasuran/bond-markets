import tokenContract from "../../../../server/test/contracts/market-token.json";
import safetyContract from "../../../../server/test/contracts/market-safety.json";
import { isSolanaAddress, parseTokenReferences } from "../reference";

const mint = tokenContract.token.address;
const pool = tokenContract.token.topPool.address;
const pumpMint = safetyContract.address;

describe("market references", () => {
  it.each([
    [`https://www.geckoterminal.com/solana/pools/${pool}`, { kind: "pool", address: pool }],
    [`https://geckoterminal.com/solana/tokens/${mint}`, { kind: "mint", address: mint }],
    [`https://dexscreener.com/solana/${pool}?utm_source=chat`, { kind: "pool", address: pool }],
    [`https://pump.fun/coin/${pumpMint}`, { kind: "mint", address: pumpMint }],
    [`https://jup.ag/tokens/${mint}`, { kind: "mint", address: mint }],
    [`https://jup.ag/swap/SOL-${mint}`, { kind: "mint", address: mint }],
    [`https://birdeye.so/token/${mint}?chain=solana`, { kind: "mint", address: mint }],
    [`https://www.birdeye.so/solana/token/${mint}`, { kind: "mint", address: mint }],
    [`solscan.io/token/${mint}#holders`, { kind: "mint", address: mint }],
  ])("parses %s", (link, reference) => {
    expect(parseTokenReferences(link)).toEqual([reference]);
  });

  it("preserves order and mint case in mixed text and deduplicates references", () => {
    const text = `Look at ($jup), $BONK! [this pool](https://dexscreener.com/solana/${pool}). ${mint}, again $JUP.`;
    expect(parseTokenReferences(text)).toEqual([
      { kind: "symbol", symbol: "JUP" },
      { kind: "symbol", symbol: "BONK" },
      { kind: "pool", address: pool },
      { kind: "mint", address: mint },
    ]);
  });

  it.each([
    "cryptocurrency is base58 text but too short",
    "z".repeat(44), // in the length window, but decodes to 33 bytes
    "$500 and some$BONK and $this_is_a_word",
    `$${mint}`,
    `${mint}extra`,
    `https://geckoterminal.com.example/solana/pools/${pool}`,
    `https://elsewhere.example/solscan.io/token/${mint}?ref=$JUP`,
    `https://solscan.io@example.test/token/${mint}`,
    `https://solscan.io/token/${mint}/other`,
    `https://solscan.io/account/${mint}`,
    `https://solscan.io/token/${mint}?cluster=devnet`,
    `https://dexscreener.com/ethereum/${pool}`,
    `https://birdeye.so/token/${mint}?chain=solana&chain=sui`,
    `pump.fun/coin/${pumpMint}//`,
  ])("ignores %s", (text) => {
    expect(parseTokenReferences(text)).toEqual([]);
  });

  it("validates the whole address", () => {
    expect(isSolanaAddress(mint)).toBe(true);
    expect(isSolanaAddress(`${mint}\n`)).toBe(false);
    expect(isSolanaAddress(mint.replace("J", "0"))).toBe(false);
  });
});
