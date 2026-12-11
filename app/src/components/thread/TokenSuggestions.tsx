import { Pressable, ScrollView, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useMarketSearch, useMarketTrending } from "@/market/hooks";
import { MarketTokenList } from "@/market/MarketTokenList";
import { cashtagMatches, useSettledMarketTerm, type SuggestedToken } from "@/market/token-search";
import { useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

export function TokenChoices({ tokens, onPick }: { tokens: SuggestedToken[]; onPick: (token: SuggestedToken) => void }) {
  const { c, space } = useTokens();
  return (
    <ScrollView accessibilityRole="menu" accessibilityLabel="Token suggestions" keyboardShouldPersistTaps="handled" style={{ maxHeight: 144 }}>
      {tokens.map((token) => (
        <Pressable key={token.address} accessibilityRole="menuitem" accessibilityLabel={`Choose ${token.symbol ?? "mint"} ${token.address}`}
          onPress={() => onPick(token)} style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2],
            paddingHorizontal: space[2], borderBottomWidth: 1, borderBottomColor: c.border }}>
          <Txt variant="callout" numberOfLines={1} style={{ flex: 1 }}>{token.symbol ? `$${token.symbol}` : token.name || "Solana token"}</Txt>
          <Txt variant="mono" muted>{shortMiddle(token.address)}</Txt>
        </Pressable>
      ))}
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
    <View>
      <MarketTokenList pending={settled !== prefix || result.isPending} error={result.error} retry={() => void result.refetch()}
        empty="No matching tokens. Type a ticker or paste a Solana mint.">
        {tokens.length ? [<TokenChoices key="matches" tokens={tokens} onPick={onPick} />] : []}
      </MarketTokenList>
    </View>
  );
}
