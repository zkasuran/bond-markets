import type { useBond } from "../state/store";
import type { QueryClient } from "@tanstack/react-query";

// Metro selects register.android on Android. No launcher subscription elsewhere.
export const observeWatchlistWidgets: (store: typeof useBond, queries: QueryClient) => void = () => undefined;
