import { useMemo, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { Txt } from "@/components/ui/Text";
import { formatMarketTime, formatPriceUsd } from "@/market/format";
import { useMarketToken } from "@/market/hooks";
import { MarketAsOf } from "@/market/MarketAsOf";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { parseTokenReferences } from "@/market/reference";
import { tokenSafetyRoute } from "@/market/safety/route";
import { useTokenLookup } from "@/market/token-search";
import { tokenCardSnapshot } from "@/model/token-card";
import { touchTarget, useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

export function useTokenCardOffer(text: string, { selectedMint, initialTextOnlyMint }: {
  selectedMint?: string;
  initialTextOnlyMint?: string;
} = {}) {
  const reference = useMemo(() => selectedMint ? { kind: "mint" as const, address: selectedMint } : parseTokenReferences(text)[0], [selectedMint, text]);
  const key = reference?.kind === "symbol" ? `$${reference.symbol}` : reference && `${reference.kind}:${reference.address}`;
  const [dismissed, setDismissed] = useState(initialTextOnlyMint ? `mint:${initialTextOnlyMint}` : undefined);
  const offered = key !== undefined && key !== dismissed;
  const { mint, hint: lookupHint, retry } = useTokenLookup(offered ? reference : undefined);
  const quote = useMarketToken(mint);
  const cachedQuote = quote.data && (quote.data.stale || quote.error) ? quote.data : undefined;
  const snapshot = quote.data && !cachedQuote ? tokenCardSnapshot(quote.data) : undefined;
  const hint = lookupHint ?? quote.error?.message ?? (quote.data && !snapshot ? "No fresh quote yet. Retry or send as text." : undefined);

  return {
    offered, mint, snapshot, cachedQuote, hint,
    dismiss: () => setDismissed(key),
    reset: () => setDismissed(undefined),
    retry: () => {
      if (mint) void quote.refetch();
      else retry();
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

export function TokenCardOffer({ offer, roomId, parentId, sending, error }: {
  offer: ReturnType<typeof useTokenCardOffer>;
  roomId?: string;
  parentId?: string;
  sending: boolean;
  error: string | null;
}) {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  const { mint, snapshot, cachedQuote, hint } = offer;
  return (
    <View style={{ gap: 4, backgroundColor: c.surfaceAlt, borderRadius: radius.md, padding: space[2] }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center" }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Show token card" disabled={!mint || sending}
          onPress={() => { if (mint) router.push({ pathname: "/token/[address]", params: { address: mint, roomId, parentId } }); }} style={{ ...touchTarget, justifyContent: "center" }}>
          <Txt variant="label" color={c.brand}>Show token card</Txt>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Remove token card" onPress={offer.dismiss} disabled={sending} style={{ ...touchTarget, justifyContent: "center" }}>
          <Txt variant="caption" muted>Text only</Txt>
        </Pressable>
      </View>
      {snapshot ? (
        <>
          <Txt variant="mono" style={{ fontVariant: ["tabular-nums"] }}>
            {`${snapshot.symbol} · ${formatPriceUsd(snapshot.snapshotPriceUsd)} · ${shortMiddle(snapshot.address)}`}
          </Txt>
          <Txt variant="caption" muted>{`Quote as of ${formatMarketTime(snapshot.snapshotAt)}`}</Txt>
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
          <Pressable accessibilityRole="button" accessibilityLabel="Retry token lookup" onPress={offer.retry} disabled={sending} style={{ ...touchTarget, justifyContent: "center" }}>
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
