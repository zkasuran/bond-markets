import { BackgroundTaskResult } from "expo-background-task";
import { defineTask } from "expo-task-manager";
import { readStoredIdentityKeys } from "../identity/storage";
import {
  ALERT_INBOX_TASK, getAlertNotificationAccess, hasPhoneNotifications, installAlertNotificationHandler,
} from "./notifications";
import { pollAlertInbox } from "./runtime";

if (hasPhoneNotifications) {
  installAlertNotificationHandler();
  defineTask(ALERT_INBOX_TASK, async ({ error }) => {
    if (error) return BackgroundTaskResult.Failed;
    try {
      if (await getAlertNotificationAccess() === "enabled") {
        const signer = await readStoredIdentityKeys();
        if (signer) await pollAlertInbox(signer, true);
      }
      return BackgroundTaskResult.Success;
    } catch {
      return BackgroundTaskResult.Failed;
    }
  });
}
