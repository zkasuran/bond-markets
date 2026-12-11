// Load or create the device identity. The Ed25519 secret lives in expo-secure-store on
// native (iOS Keychain, Android Keystore). Web has no secure enclave, so it falls back
// to localStorage and the identity is labeled lower assurance rather than pretending
// otherwise. See DESIGN.md sec 5.
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { base64urlnopad } from "@scure/base";
import type { Identity } from "../model/node";
import { generateKeypair, keypairFromStoredSecret } from "./keys";
import { bondGatewayBaseUrl } from "../bridge/net";
import { loadSeekerProfile } from "../seeker/profile";

const SECRET_KEY = "bond.identity.secret";
const META_KEY = "bond.identity.meta";

export interface StoredIdentity {
  identity: Identity;
  secretKey: Uint8Array;
  assurance: "device" | "web";
}

async function readItem(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

async function writeItem(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // ignore, web identity is best-effort
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

/** Read the existing device signer without generating a new identity in a headless task. */
export async function readStoredIdentityKeys() {
  const existing = await readItem(SECRET_KEY);
  return existing ? keypairFromStoredSecret(existing) : null;
}

export { readStoredIdentityKeys as loadStoredKeypair };

export async function loadOrCreateIdentity(displayName = "You"): Promise<StoredIdentity> {
  const assurance: StoredIdentity["assurance"] = Platform.OS === "web" ? "web" : "device";
  const stored = await readStoredIdentityKeys();
  if (stored) {
    const metaRaw = await readItem(META_KEY);
    const name = metaRaw ? (JSON.parse(metaRaw).displayName ?? displayName) : displayName;
    const seekerAttestation = await loadSeekerProfile(bondGatewayBaseUrl(), stored.did);
    return {
      identity: { did: stored.did, displayName: name, kind: "human", ...(seekerAttestation && { seekerAttestation }) },
      secretKey: stored.secretKey,
      assurance,
    };
  }
  const kp = generateKeypair();
  await writeItem(SECRET_KEY, base64urlnopad.encode(kp.secretKey));
  await writeItem(META_KEY, JSON.stringify({ displayName }));
  return {
    identity: { did: kp.did, displayName, kind: "human" },
    secretKey: kp.secretKey,
    assurance,
  };
}

export async function setDisplayName(displayName: string): Promise<void> {
  await writeItem(META_KEY, JSON.stringify({ displayName }));
}
