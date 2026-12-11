import type { AlertCondition } from "../model/alert";

export function alertConditionText({ kind, threshold, windowMinutes }: AlertCondition): string {
  switch (kind) {
    case "price_above": return `Price above $${threshold}`;
    case "price_below": return `Price below $${threshold}`;
    case "move_pct": return `Price moves ${threshold}% in ${windowMinutes} min`;
    case "liquidity_drop_pct": return `Liquidity drops ${threshold}% in ${windowMinutes} min`;
  }
}
