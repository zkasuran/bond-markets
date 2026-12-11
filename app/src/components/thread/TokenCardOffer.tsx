import { useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { Txt } from "@/components/ui/Text";
import { formatPriceUsd } from "@/market/format";
import { useMarketPoolToken, useMarketSearch, useMarketToken } from "@/market/hooks";
import { MarketAsOf } from "@/market/MarketAsOf";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { parseTokenReferences } from "@/market/reference";
import { tokenSafetyRoute } from "@/market/safety/route";
import { tokenCardSnapshot } from "@/model/token-card";
import { useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

export function useTokenCardOffer(text: string, initialDismissed?: string) {
  const reference = useMemo(() => parseTokenReferences(text)[0], [text]);
  const key = reference?.kind === "symbol" ? `$${reference.symbol}` : reference?.address;
  const [dismissed, setDismissed] = useState(initialDismissed);
  const offered = key !== undefined && key !== dismissed;
  const symbol = offered && reference.kind === "symbol" ? reference.symbol : "";
  const [settledSymbol, setSettledSymbol] = useState("");
  useEffect(() => {
    if (!symbol) return;
    const timer = setTimeout(() => setSettledSymbol(symbol), 250);
    return () => clearTimeout(timer);
  }, [symbol]);

  const search = useMarketSearch(symbol === settledSymbol ? symbol : "");
  const pool = useMarketPoolToken(offered && reference.kind === "pool" ? reference.address : null);
  const exact = new Set(search.data?.results.filter((r) => r.symbol?.toUpperCase() === symbol).map((r) => r.address));
  const mint = offered && reference.kind === "mint" ? reference.address
    : pool.data?.address ?? (exact.size === 1 ? [...exact][0] : undefined);
  const quote = useMarketToken(mint);
  const cachedQuote = quote.data && (quote.data.stale || quote.error) ? quote.data : undefined;
  const snapshot = quote.data && !cachedQuote ? tokenCardSnapshot(quote.data) : undefined;
  const error = search.error ?? pool.error ?? quote.error;
  let hint: string | undefined;
  if (error) hint = error.message;
  else if (exact.size > 1) hint = `Several mints use $${symbol}. Paste the mint you mean.`;
  else if (offered && !mint && (search.data || pool.isSuccess)) hint = "Token not found. Check the mint or send as text.";
  else if (quote.data && !snapshot) hint = "No fresh quote yet. Retry or send as text.";

  return {
    offered, mint, snapshot, cachedQuote, hint,
    dismiss: () => setDismissed(key),
    reset: () => setDismissed(undefined),
    retry: () => {
      if (mint) void quote.refetch();
      else if (reference?.kind === "pool") void pool.refetch();
      else if (symbol) void search.refetch();
    },
    async atSend() {
      // A draft can sit open while the market moves. Ask for the quote at send time.
      const { data } = await quote.refetch({ throwOnError: true });
      const latest = data && tokenCardSnapshot(data);
      if (!latest || latest.address !== mint) throw new Error("No fresh quote yet. Retry or send as text.");
      return latest;
    },
  };
}

export function TokenCardOffer({ offer, sending, error }: {
  offer: ReturnType<typeof useTokenCardOffer>;
  sending: boolean;
  error: string | null;
}) {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  const { mint, snapshot, cachedQuote, hint } = offer;
  return (
    <View style={{ gap: 4, backgroundColor: c.surfaceAlt, borderRadius: radius.md, padding: space[2] }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Txt variant="label" color={c.brand}>Token card</Txt>
        <Pressable accessibilityRole="button" accessibilityLabel="Remove token card" onPress={offer.dismiss} disabled={sending} hitSlop={6}>
          <Txt variant="caption" muted>Text only</Txt>
        </Pressable>
      </View>
      {snapshot ? (
        <>
          <Txt variant="mono" numberOfLines={2} style={{ fontVariant: ["tabular-nums"] }}>
            {`${snapshot.symbol} · ${formatPriceUsd(snapshot.snapshotPriceUsd)} · ${shortMiddle(snapshot.address)}`}
          </Txt>
          <PoweredByCoingecko />
        </>
      ) : cachedQuote ? (
        <>
          <Txt variant="mono">{formatPriceUsd(cachedQuote.token.priceUsd)}</Txt>
          <MarketAsOf asOf={cachedQuote.asOf} cached />
          <PoweredByCoingecko />
        </>
      ) : hint ? null : (
        <View accessibilityLabel="Looking up token" style={{ height: 16, width: "62%", borderRadius: 4, backgroundColor: c.surfaceSunken }} />
      )}
      {error || hint ? (
        <View style={{ flexDirection: "row", gap: space[2], alignItems: "center" }}>
          <Txt variant="caption" muted style={{ flex: 1 }}>{error || hint}</Txt>
          <Pressable accessibilityRole="button" onPress={offer.retry} disabled={sending} hitSlop={6}>
            <Txt variant="caption" color={c.brand}>Retry</Txt>
          </Pressable>
        </View>
      ) : null}
      {mint ? (
        <Txt variant="caption" color={c.brand} accessibilityRole="link" onPress={() => {
          Keyboard.dismiss();
          router.push(tokenSafetyRoute(mint));
        }}>Check token safety</Txt>
      ) : null}
    </View>
  );
}
