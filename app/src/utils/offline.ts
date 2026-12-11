import { isOffline } from "./network-state";

export const OFFLINE_MESSAGE = "You're offline. Turn off airplane mode or connect to Wi-Fi then try again.";
export const CHECK_CONNECTION = "Check your connection and turn off airplane mode if it's on.";

export class OfflineError extends Error {
  constructor() {
    super(OFFLINE_MESSAGE);
    this.name = "OfflineError";
  }
}

export function requireConnection(): void {
  if (isOffline()) throw new OfflineError();
}
