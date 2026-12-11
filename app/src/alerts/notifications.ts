import * as BackgroundTask from "expo-background-task";
import * as Notifications from "expo-notifications";
import { AndroidImportance, AndroidNotificationVisibility, IosAuthorizationStatus } from "expo-notifications";
import { Linking, Platform } from "react-native";
import type { AlertReceipt } from "./contracts";
import { alertConditionText } from "./description";
import { alertTokenLink } from "./links";
import { alertNotificationsEnabled } from "./preferences";

const CHANNEL = "price-alerts";
const PROMPTED = "bond.alerts.permission-requested";
const IDENTIFIER_PREFIX = "bond-alert:";
export const ALERT_INBOX_TASK = "bond-markets.alert-inbox";
export const hasPhoneNotifications = Platform.OS === "android" || Platform.OS === "ios";
export type AlertNotificationAccess = "enabled" | "prompt" | "settings" | "unsupported";

async function ensureChannel() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: "Price alerts",
    importance: AndroidImportance.HIGH,
    enableVibrate: true,
    vibrationPattern: [0, 150, 80, 150],
    lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
  });
}

async function accessFor(settings: Notifications.NotificationPermissionsStatus): Promise<AlertNotificationAccess> {
  if (!settings.granted && settings.ios?.status !== IosAuthorizationStatus.PROVISIONAL) {
    return settings.canAskAgain ? "prompt" : "settings";
  }
  if (Platform.OS === "android") {
    const channel = await Notifications.getNotificationChannelAsync(CHANNEL);
    if (channel?.importance === AndroidImportance.NONE) return "settings";
  }
  return "enabled";
}

export async function getAlertNotificationAccess(): Promise<AlertNotificationAccess> {
  return hasPhoneNotifications ? accessFor(await Notifications.getPermissionsAsync()) : "unsupported";
}

let registration: Promise<void> | undefined;

export function registerAlertInbox(): Promise<void> {
  return registration ??= (async () => {
    if (await BackgroundTask.getStatusAsync() !== BackgroundTask.BackgroundTaskStatus.Available) return;
    await BackgroundTask.registerTaskAsync(ALERT_INBOX_TASK, { minimumInterval: 15 });
  })().finally(() => { registration = undefined; });
}

async function activateNotifications(reason: "first-create" | "explicit"): Promise<AlertNotificationAccess> {
  if (!hasPhoneNotifications) return "unsupported";
  // Android requires a channel before showing its first notification permission dialog.
  await ensureChannel();
  let access = await getAlertNotificationAccess();
  if (access === "prompt") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { default: storage }: typeof import("@react-native-async-storage/async-storage") = require("@react-native-async-storage/async-storage");
    if (reason === "explicit" || await storage.getItem(PROMPTED) === null) {
      await storage.setItem(PROMPTED, "1");
      access = await accessFor(await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowSound: true }, android: {},
      }));
    }
  } else if (access === "settings" && reason === "explicit") {
    await Linking.openSettings();
  }
  if (access === "enabled") await registerAlertInbox().catch(() => {});
  return access;
}

let activation: Promise<AlertNotificationAccess> | undefined;

export function enableAlertNotifications(reason: "first-create" | "explicit"): Promise<AlertNotificationAccess> {
  return activation ??= activateNotifications(reason).finally(() => { activation = undefined; });
}

export async function postAlertNotification(node: AlertReceipt): Promise<boolean> {
  // Muted entries still advance the inbox cursor. Turning the type back on affects future receipts.
  if (!await alertNotificationsEnabled(node.payload.kind)) return true;
  if (await getAlertNotificationAccess() !== "enabled") return false;
  const url = alertTokenLink(node.payload.token, node.roomId);
  if (!url) return false;
  await ensureChannel();
  const { token, kind } = node.payload;
  const mint = `${token.slice(0, 6)}…${token.slice(-4)}`;
  await Notifications.scheduleNotificationAsync({
    identifier: `${IDENTIFIER_PREFIX}${node.id}`,
    content: {
      title: kind === "liquidity_drop_pct" ? "Liquidity alert" : "Price alert",
      body: `${mint} · ${alertConditionText(node.payload)}`,
      sound: "default",
      data: { url },
    },
    trigger: Platform.OS === "android" ? { channelId: CHANNEL } : null,
  });
  return true;
}

export function isAlertNotification(identifier: unknown): identifier is string {
  return typeof identifier === "string" && identifier.startsWith(IDENTIFIER_PREFIX) &&
    /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(identifier.slice(IDENTIFIER_PREFIX.length));
}

export function installAlertNotificationHandler() {
  Notifications.setNotificationHandler({
    async handleNotification(notification) {
      const show = isAlertNotification(notification.request?.identifier);
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
}
