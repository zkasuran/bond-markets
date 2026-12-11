import { Ionicons } from "@expo/vector-icons";
import { useState, type ReactNode } from "react";
import { TextInput, View } from "react-native";
import { useTokens } from "@/theme";
import { normalizeSearchTerm } from "./client";
import { useMarketSearch } from "./hooks";
import { MarketTokenList } from "./MarketTokenList";
import type { MarketRowToken } from "./MarketTokenRow";
import { cashtagMatches, useSettledMarketTerm } from "./token-search";

export function MarketSearch({ renderRow }: { renderRow: (token: MarketRowToken, key: string) => ReactNode }) {
  const { c, space, radius, font } = useTokens();
  const [input, setInput] = useState("");
  const term = normalizeSearchTerm(input);
  const cashtag = input.trimStart().startsWith("$");
  const settled = useSettledMarketTerm(term || null);
  const search = useMarketSearch(settled ?? "");
  const prefix = term.toUpperCase();
  const results = search.data?.results ?? [];
  // Keep provider ranking within each group and put an exact symbol ahead of prefix matches.
  const exact = results.filter(({ symbol }) => symbol?.toUpperCase() === prefix);
  const ordered = cashtag ? cashtagMatches(results, prefix) : [...exact, ...results.filter((result) => !exact.includes(result))];

  return (
    <View style={{ gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[3], borderRadius: radius.lg, borderWidth: 1, borderColor: c.borderStrong, backgroundColor: c.surface }}>
        <Ionicons name="search-outline" size={20} color={c.textMuted} />
        <TextInput
          accessibilityLabel="Search Solana tokens"
          placeholder="Search $JUP, token name or mint"
          placeholderTextColor={c.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          maxLength={100}
          value={input}
          onChangeText={setInput}
          style={{ flex: 1, minHeight: 52, color: c.text, fontFamily: font.sans, fontSize: 15 }}
        />
      </View>
      {term ? (
        <MarketTokenList
          pending={term !== settled || search.isPending}
          error={search.error}
          retry={() => void search.refetch()}
          empty="No tokens match. Try a different symbol or paste a mint."
        >
          {ordered.map((result) => renderRow(result, result.address))}
        </MarketTokenList>
      ) : null}
    </View>
  );
}
