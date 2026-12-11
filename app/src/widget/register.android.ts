import { registerWidgetTaskHandler } from "react-native-android-widget";
import { AppState } from "react-native";
import { bondGatewayBaseUrl } from "../bridge/net";
import { loadStoredKeypair } from "../identity/storage";
import { readPersonalWatchlist } from "../market/personal-watchlist";
import type { useBond } from "../state/store";
import { createStorage } from "../store";
import { widgetPrices } from "./prices";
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

/** Subscribe only in the foreground app. The store publishes list edits after the durable write. */
export function observeWatchlistWidgets(store: typeof useBond) {
  const refresh = () => { void tasks.watchlistChanged().catch(() => undefined); };
  if (store.getState().ready) refresh();
  const unsubscribe = store.subscribe((next, previous) => {
    const listChanged = next.personalWatchlist !== previous.personalWatchlist;
    if (next.ready && (!previous.ready || listChanged || next.identity?.did !== previous.identity?.did)) refresh();
  });
  // Pick up price moves from the foreground session when the launcher becomes visible.
  const lifecycle = AppState.addEventListener("change", (state) => {
    if (state === "background" && store.getState().ready) refresh();
  });
  return () => { unsubscribe(); lifecycle.remove(); };
}
