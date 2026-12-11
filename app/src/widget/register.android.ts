import { registerWidgetTaskHandler } from "react-native-android-widget";
import { AppState } from "react-native";
import type { QueryClient } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import { loadStoredKeypair } from "../identity/storage";
import { readPersonalWatchlist } from "../market/personal-watchlist";
import { readMarketPrices } from "../market/contracts";
import type { useBond } from "../state/store";
import { createStorage } from "../store";
import { selectWidgetTokens, widgetQuoteData } from "./data";
import { rememberWidgetPrices, widgetPrices } from "./prices";
import { createWidgetMarketClient } from "./session";
import { createWidgetTasks } from "./tasks";

// A launcher task can start a fresh JS runtime before React or the room store mounts.
const storage = createStorage();
const tasks = createWidgetTasks(async () => {
  const signer = await loadStoredKeypair();
  if (!signer) return null;
  const tokens = await readPersonalWatchlist(storage);
  const baseUrl = bondGatewayBaseUrl();
  return {
    tokens,
    prices: widgetPrices(storage, signer.did, baseUrl, async (addresses, signal) => {
      const client = await createWidgetMarketClient(signer, baseUrl);
      return client.prices(addresses, signal);
    }),
  };
});

registerWidgetTaskHandler(tasks.widgetTaskHandler);

// A successful app price query already came through the authenticated market client.
// Reuse it only when it covers every visible mint for the current gateway and device.
function observeMarketPrices(store: typeof useBond, queries: QueryClient) {
  return queries.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const [area, origin, did, route, addresses] = event.query.queryKey;
    const baseUrl = bondGatewayBaseUrl();
    const state = store.getState();
    if (!state.ready || area !== "market" || origin !== baseUrl || route !== "prices" ||
      typeof did !== "string" || did !== state.identity?.did || !Array.isArray(addresses)) return;
    const tokens = selectWidgetTokens(state.personalWatchlist);
    if (!tokens.length || !tokens.every(({ address }) => addresses.includes(address))) return;
    let response;
    try {
      response = readMarketPrices(event.action.data);
    } catch {
      return;
    }
    const mints = new Set(tokens.map(({ address }) => address));
    const quotes = { ...response, prices: response.prices.filter(({ address }) => mints.has(address)) };

    void tasks.refreshPinned(async () => {
      await rememberWidgetPrices(storage, did, baseUrl, quotes);
      return widgetQuoteData(tokens, quotes);
    }).catch(() => undefined);
  });
}

/** Subscribe only in the foreground app. The store publishes list edits after the durable write. */
export function observeWatchlistWidgets(store: typeof useBond, queries: QueryClient) {
  const refresh = () => { void tasks.refreshPinned().catch(() => undefined); };
  const unsubscribePrices = observeMarketPrices(store, queries);
  if (store.getState().ready) refresh();
  const unsubscribe = store.subscribe((next, previous) => {
    const listChanged = next.personalWatchlist !== previous.personalWatchlist;
    if (next.ready && (!previous.ready || listChanged || next.identity?.did !== previous.identity?.did)) refresh();
  });
  // Pick up price moves from the foreground session when the launcher becomes visible.
  const lifecycle = AppState.addEventListener("change", (state) => {
    if (state === "background" && store.getState().ready) refresh();
  });
  return () => { unsubscribe(); unsubscribePrices(); lifecycle.remove(); };
}
