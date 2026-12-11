import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useIsFocused } from "expo-router";
import { AppState } from "react-native";
import { useStore } from "zustand";
import { useVisibleMarketPrices } from "@/market/hooks";
import { createThreadQuoteStore, publishThreadQuotes, type ThreadQuoteStore } from "./thread-quotes";

const NO_MINTS: readonly string[] = [];

export const ThreadQuoteContext = createContext(createThreadQuoteStore());

export function useThreadQuote(id: string | undefined, mint: string) {
  const store = useContext(ThreadQuoteContext);
  return useStore(store, ({ visible, quotes }) => id && visible.get(id) === mint ? quotes.get(id) : undefined);
}

/** Poll outside the list so quote updates only wake cards whose selected quote changes. */
export function ThreadPrices({ store }: { store: ThreadQuoteStore }) {
  const focused = useIsFocused();
  const [appState, setAppState] = useState(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);
  const visible = useStore(store, (state) => state.visible);
  const addresses = useMemo(() => [...visible.values()], [visible]);
  const active = focused && (!appState || appState === "active");
  const quotes = useVisibleMarketPrices(active ? addresses : NO_MINTS);
  useEffect(() => publishThreadQuotes(store, visible, quotes), [store, visible, quotes]);
  return null;
}
