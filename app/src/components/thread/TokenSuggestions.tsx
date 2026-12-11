import { Pressable, ScrollView } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useMarketSearch, useMarketTrending } from "@/market/hooks";
import { InlineMarketTokenList, type MarketTokenSection } from "@/market/MarketTokenList";
import { cashtagMatches, useSettledMarketTerm, type SuggestedToken } from "@/market/token-search";
import { useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

export function TokenChoices({ tokens, onPick, status }: {
  tokens: SuggestedToken[];
  onPick: (token: SuggestedToken) => void;
  status?: Pick<MarketTokenSection, "asOf" | "pending" | "paused" | "error" | "stale" | "refetch">;
}) {
  const { c, space } = useTokens();
  return (
    <ScrollView accessibilityRole="menu" accessibilityLabel="Token suggestions" keyboardShouldPersistTaps="handled" style={{ maxHeight: 144 }}>
      <InlineMarketTokenList
        section={{ key: "suggestions", label: "token suggestions", items: tokens.map((token) => ({ key: token.address, token })),
          empty: "No matching tokens. Type a ticker or paste a Solana mint.", skeletonCount: 2, cached: tokens.length > 0, ...status }}
        renderRow={({ address, symbol = null, name = null }, key) => (
          <Pressable key={key} accessibilityRole="menuitem" accessibilityLabel={`Choose ${symbol ?? "mint"} ${address}`}
            onPress={() => onPick({ address, symbol, name })} style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2],
              paddingHorizontal: space[2], borderBottomWidth: 1, borderBottomColor: c.border }}>
            <Txt variant="callout" numberOfLines={1} style={{ flex: 1 }}>{symbol ? `$${symbol}` : name || "Solana token"}</Txt>
            <Txt variant="mono" muted>{shortMiddle(address)}</Txt>
          </Pressable>
        )}
      />
    </ScrollView>
  );
}

export function TokenSuggestions({ prefix, onPick }: { prefix: string; onPick: (token: SuggestedToken) => void }) {
  const settled = useSettledMarketTerm(prefix);
  const search = useMarketSearch(settled ?? "");
  // Bond search needs a non-empty term. Offer trending mints until the first letter is typed.
  const trending = useMarketTrending(settled === "");
  const result = prefix ? search : trending;
  const rows = prefix ? search.data?.results : trending.data?.pools.map((pool) => pool.baseToken);
  const tokens = settled === prefix ? cashtagMatches(rows ?? [], prefix).slice(0, 5) : [];
  return (
    <TokenChoices tokens={tokens} onPick={onPick} status={{ pending: settled !== prefix || result.isPending,
      asOf: settled === prefix ? result.data?.asOf : undefined, paused: result.isPaused, error: result.error,
      stale: result.data?.stale, refetch: settled === prefix ? result.refetch : undefined }} />
  );
}
