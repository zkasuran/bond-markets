import type { MarketWalletPnlResponse } from "../contracts";

// Subtract validated decimal strings at a shared scale without rounding the receipt.
function subtract(latest: string, posted: string): string {
  const [latestWhole, latestFraction = ""] = latest.split(".");
  const [postedWhole, postedFraction = ""] = posted.split(".");
  const scale = Math.max(latestFraction.length, postedFraction.length);
  const delta = BigInt(latestWhole + latestFraction.padEnd(scale, "0")) -
    BigInt(postedWhole + postedFraction.padEnd(scale, "0"));
  if (scale === 0 || delta === 0n) return delta.toString();
  const negative = delta < 0n;
  const digits = (negative ? -delta : delta).toString().padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return `${negative ? "-" : ""}${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ""}`;
}

function sameAmount(latest: string | null, posted: string | null): boolean {
  return latest === posted || (latest !== null && posted !== null && subtract(latest, posted) === "0");
}

export function comparePnl(latest: MarketWalletPnlResponse, posted: MarketWalletPnlResponse) {
  const moversChanged = latest.tokensRanked !== posted.tokensRanked || latest.totalTokens !== posted.totalTokens ||
    latest.topTokens.length !== posted.topTokens.length || latest.topTokens.some((token, index) => {
      const before = posted.topTokens[index];
      return token.address !== before.address || token.symbol !== before.symbol ||
        !sameAmount(token.realizedPnlUsd, before.realizedPnlUsd) ||
        !sameAmount(token.unrealizedPnlUsd, before.unrealizedPnlUsd);
    });
  return {
    realized: subtract(latest.totalRealizedPnlUsd, posted.totalRealizedPnlUsd),
    unrealized: subtract(latest.totalUnrealizedPnlUsd, posted.totalUnrealizedPnlUsd),
    moversChanged,
  };
}
