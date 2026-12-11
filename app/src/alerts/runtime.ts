import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import { AppState } from "react-native";
import { create } from "zustand";
import { bondGatewayBaseUrl } from "../bridge/net";
import type { SessionSigner } from "../bridge/session";
import type { BondNode } from "../model/node";
import { createAlertClient, isAlertGateway } from "./client";
import { readAlertEntry, type AlertReceipt } from "./contracts";
import { createAlertDelivery } from "./delivery";
import { hasPhoneNotifications, postAlertNotification } from "./notifications";
import { alertNotificationsEnabled } from "./preferences";

const delivery = createAlertDelivery(AsyncStorage);

interface AlertBannerState {
  notice: AlertReceipt | null;
}

export const useAlertBanner = create<AlertBannerState>(() => ({ notice: null }));

async function presentWhileRunning(node: AlertReceipt): Promise<boolean> {
  if (AppState.currentState !== "active") return postAlertNotification(node);
  if (!await alertNotificationsEnabled(node.payload.kind)) return true;
  if (AppState.currentState !== "active") return postAlertNotification(node);
  useAlertBanner.setState({ notice: node });
  if (hasPhoneNotifications) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  return true;
}

function scope(gateway: string, did: string): string {
  return JSON.stringify([gateway, did]);
}

export async function receiveSyncedAlert(node: BondNode, did: string, gateway: string): Promise<void> {
  if (!isAlertGateway(gateway)) return;
  const entry = readAlertEntry(node);
  if (entry) await delivery.receive(scope(gateway, did), entry, presentWhileRunning);
}

export function pollAlertInbox(signer: SessionSigner, background = false): Promise<void> {
  const gateway = bondGatewayBaseUrl();
  const client = createAlertClient(signer, gateway);
  return delivery.poll(scope(gateway, signer.did), client.inbox, background ? postAlertNotification : presentWhileRunning);
}
