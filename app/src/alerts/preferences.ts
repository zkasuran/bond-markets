import type { AlertKind } from "../model/alert";

export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  price_above: "Price above",
  price_below: "Price below",
  move_pct: "Price move",
  liquidity_drop_pct: "Liquidity drop",
};

function key(kind: AlertKind): string {
  return `bond.alerts.notification.${kind}`;
}

function storage() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const module: typeof import("@react-native-async-storage/async-storage") = require("@react-native-async-storage/async-storage");
  return module.default;
}

/** Read device persistence from both the live app and the headless inbox task. */
export async function alertNotificationsEnabled(kind: AlertKind): Promise<boolean> {
  return await storage().getItem(key(kind)) !== "off";
}

export async function setAlertNotificationsEnabled(kind: AlertKind, enabled: boolean): Promise<void> {
  await storage().setItem(key(kind), enabled ? "on" : "off");
}
