import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { isSolanaAddress } from "../market/reference";
import { verifySeekerAttestation, type SeekerAttestation } from "./attestation";

// Keep the trusted issuer separate from the profile or any proof received in a room.
const ISSUER = "bond.seeker.issuer";
const PROFILE = "bond.identity.seeker";

export async function cacheSeekerKey(gateway: string, publicKey: string) {
  if (Platform.OS !== "web") await SecureStore.setItemAsync(ISSUER, JSON.stringify({ gateway, publicKey }));
}

export async function cachedSeekerKey(gateway: string): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    const key = JSON.parse(await SecureStore.getItemAsync(ISSUER) ?? "null");
    return key?.gateway === gateway && isSolanaAddress(key.publicKey) ? key.publicKey : null;
  } catch { return null; }
}

export async function saveSeekerProfile(gateway: string, proof: SeekerAttestation, publicKey: string) {
  await cacheSeekerKey(gateway, publicKey);
  await SecureStore.setItemAsync(PROFILE, JSON.stringify(proof));
}

export async function loadSeekerProfile(gateway: string, did: string): Promise<SeekerAttestation | undefined> {
  if (Platform.OS === "web") return;
  try {
    const raw = await SecureStore.getItemAsync(PROFILE);
    if (!raw || raw.length > 1024) return;
    const proof: unknown = JSON.parse(raw);
    const key = await cachedSeekerKey(gateway);
    if (key && verifySeekerAttestation(proof, key, did)) return proof;
  } catch { /* Old or unreadable profiles still have a device identity. */ }
}
