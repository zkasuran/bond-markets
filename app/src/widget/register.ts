import type { useBond } from "../state/store";

// Metro selects register.android on Android. No launcher subscription elsewhere.
export const observeWatchlistWidgets: (store: typeof useBond) => void = () => undefined;
