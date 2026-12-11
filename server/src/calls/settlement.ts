import { MarketError } from "../market/client.js";
import type { MarketService } from "../market/service.js";
import { maturity } from "./score.js";
import type { CallStore, StoredCall } from "./store.js";

/** Both the leaderboard and the room timer settle against the candle at the chain-derived horizon. */
export async function settleDueCalls(store: CallStore, rows: readonly StoredCall[], at: number,
  priceAt: MarketService["priceAt"], now: () => number) {
  let attempted = 0;
  for (const row of rows) {
    const due = maturity(row);
    if (row.exit || at < due) continue;
    attempted++;
    try {
      const close = await priceAt(row.call.token, due);
      store.settleOne(row.call.room, row.signature, close, now());
    } catch (err) {
      if (!(err instanceof MarketError)) throw err;
      // A missing candle leaves this call pending. A provider outage can wait for the next pass.
      if (err.code !== "no_candle" && err.code !== "not_found") break;
    }
  }
  return attempted;
}
