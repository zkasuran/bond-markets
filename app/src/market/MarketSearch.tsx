import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState, type ReactNode } from "react";
import { TextInput, View } from "react-native";
import { useTokens } from "@/theme";
import { normalizeSearchTerm } from "./client";
import { useMarketSearch } from "./hooks";
import { InlineMarketTokenList, type MarketTokenSection } from "./MarketTokenList";
import type { MarketRowToken } from "./MarketTokenRow";

const SEARCH_DELAY_MS = 250;

export function useMarketTabSearch() {
  const [input, setInput] = useState("");
  const [settled, setSettled] = useState("");
  const term = normalizeSearchTerm(input);
  const cashtag = input.trimStart().startsWith("$");

  useEffect(() => {
    if (!term) return;
    const timer = setTimeout(() => setSettled(term), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [term]);

  const ready = !!term && term === settled;
  const search = useMarketSearch(ready ? term : "");
  const prefix = term.toUpperCase();
  const results = search.data?.results ?? [];
  const suggestions = cashtag ? results.filter(({ symbol }) => symbol?.toUpperCase().startsWith(prefix)) : results;
  // Keep provider ranking within each group and put an exact symbol ahead of prefix matches.
  const exact = suggestions.filter(({ symbol }) => symbol?.toUpperCase() === prefix);
  const ordered = [...exact, ...suggestions.filter((result) => !exact.includes(result))];

  const section: MarketTokenSection | undefined = term ? {
    key: "search",
    label: "token search",
    items: ordered.map((token) => ({ key: token.address, token })),
    asOf: search.data?.asOf,
    pending: !ready || search.isPending,
    paused: search.isPaused,
    error: search.error,
    cached: ordered.length > 0,
    stale: search.data?.stale,
    refetch: ready ? search.refetch : undefined,
    empty: "No tokens match. Try a different symbol or paste a mint.",
  } : undefined;
  return { input, setInput, query: search, section };
}

export function MarketSearchInput({ value, onChangeText }: { value: string; onChangeText: (value: string) => void }) {
  const { c, space, radius, font } = useTokens();
  return (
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
        value={value}
        onChangeText={onChangeText}
        style={{ flex: 1, minHeight: 52, color: c.text, fontFamily: font.sans, fontSize: 15 }}
      />
    </View>
  );
}

export function MarketSearch({ renderRow }: { renderRow: (token: MarketRowToken, key: string) => ReactNode }) {
  const { space } = useTokens();
  const { input, setInput, section } = useMarketTabSearch();
  return (
    <View style={{ gap: space[3] }}>
      <MarketSearchInput value={input} onChangeText={setInput} />
      {section ? <InlineMarketTokenList section={section} renderRow={renderRow} /> : null}
    </View>
  );
}
