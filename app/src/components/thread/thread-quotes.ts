import { createStore } from "zustand/vanilla";
import type { VisibleMarketQuote } from "@/market/hooks";

type VisibleCards = ReadonlyMap<string, string>;

interface ThreadQuotes {
  visible: VisibleCards;
  quotes: ReadonlyMap<string, VisibleMarketQuote>;
}

export function createThreadQuoteStore() {
  return createStore<ThreadQuotes>(() => ({ visible: new Map(), quotes: new Map() }));
}

export type ThreadQuoteStore = ReturnType<typeof createThreadQuoteStore>;

function sameEntries<T>(a: ReadonlyMap<string, T>, b: ReadonlyMap<string, T>) {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

export function setVisibleCards(store: ThreadQuoteStore, visible: VisibleCards) {
  const previous = store.getState();
  if (sameEntries(visible, previous.visible)) return;
  const quotes = new Map(previous.quotes);
  for (const id of quotes.keys()) {
    if (visible.get(id) !== previous.visible.get(id)) quotes.delete(id);
  }
  store.setState({ visible, quotes });
}

export function publishThreadQuotes(
  store: ThreadQuoteStore,
  visible: VisibleCards,
  byMint: Readonly<Partial<Record<string, VisibleMarketQuote>>>,
) {
  const previous = store.getState();
  if (previous.visible !== visible) return;
  const quotes = new Map<string, VisibleMarketQuote>();
  for (const [id, mint] of visible) {
    const quote = byMint[mint];
    if (quote) quotes.set(id, quote);
  }
  if (!sameEntries(quotes, previous.quotes)) store.setState({ quotes });
}
