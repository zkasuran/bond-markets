import {
  readMarketMeta, readMarketOhlcv, readMarketPools, readMarketSafety, readMarketScreen, readMarketToken, readMarketWalletPnl,
} from "./contracts";

/** Scout embeds a market response in its tool result. Check saved replies just like fresh ones. */
export function readScoutCard(result: unknown) {
  if (!result || typeof result !== "object" || !("card" in result)) return null;
  const card = result.card;
  if (!card || typeof card !== "object" || !("kind" in card)) return null;
  const kind = card.kind;
  try {
    switch (kind) {
      case "token": return { kind, ...readMarketToken(card) } as const;
      case "safety": return { kind, ...readMarketSafety(card) } as const;
      case "chart": {
        const history = readMarketOhlcv(card);
        return history.candles.length <= 24 ? { kind, ...history } as const : null;
      }
      case "pools": {
        const list = "preset" in card ? readMarketScreen(card) : { ...readMarketPools(card), preset: null };
        return list.pools.length <= 5 ? { kind, ...list } as const : null;
      }
      case "pnl": {
        const pnl = readMarketWalletPnl(card);
        if (pnl.topTokens.length > 5 || pnl.topTokens.length > pnl.tokensRanked || pnl.tokensRanked > pnl.totalTokens) return null;
        return { kind, ...pnl } as const;
      }
      default: return null;
    }
  } catch {
    return null;
  }
}

export type ScoutCard = NonNullable<ReturnType<typeof readScoutCard>>;

/** Lookup and fiat conversions keep the market metadata outside their null card. */
export function readScoutMarketSource(result: object) {
  if (!("card" in result) || result.card !== null) return null;
  const lookup = "matches" in result && Array.isArray(result.matches);
  const fiat = "fiatPerUsdc" in result && typeof result.fiatPerUsdc === "string";
  if (!lookup && !fiat) return null;
  try {
    return readMarketMeta(result);
  } catch {
    return null;
  }
}
