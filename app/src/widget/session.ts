import * as SecureStore from "expo-secure-store";
import { createDeviceSessions, type DeviceSession, type SessionSigner } from "../bridge/session";
import { createMarketClient } from "../market/client";

const SESSION_KEY = "bond.widget.session.v1";

function readSession(raw: string | null): DeviceSession | null {
  if (!raw || raw.length > 4096) return null;
  try {
    const data = JSON.parse(raw) as Partial<DeviceSession> | null;
    if (data && typeof data.baseUrl === "string" && typeof data.did === "string" &&
      typeof data.token === "string" && /^[\x21-\x7e]{1,512}$/.test(data.token) &&
      typeof data.expiresAt === "number" && Number.isSafeInteger(data.expiresAt)) {
      return { baseUrl: data.baseUrl, did: data.did, token: data.token, expiresAt: data.expiresAt };
    }
  } catch {
    // Invalid storage is a cache miss. Authenticate with a fresh device challenge.
  }
  return null;
}

export async function createWidgetMarketClient(signer: SessionSigner, baseUrl?: string) {
  const saved = readSession(await SecureStore.getItemAsync(SESSION_KEY));
  const sessions = createDeviceSessions(saved, (session) => session
    ? SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session))
    : SecureStore.deleteItemAsync(SESSION_KEY));
  return createMarketClient({ signer, baseUrl, sessions });
}
