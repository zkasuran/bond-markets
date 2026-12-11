import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { Storage } from "../store/types";
import type { AdapterKind, GatewayConfig } from "./adapter";
import { httpGateway } from "./net";

export interface StoredBridge {
  id: string;
  kind: AdapterKind;
  displayName: string;
  config: GatewayConfig;
}

const LEGACY = "bond.bridges";
const VAULT = "bond.bridges.secure.v1";
let pending: Promise<void> = Promise.resolve();

function storedBridges(value: unknown): StoredBridge[] {
  if (!Array.isArray(value)) return [];
  return value.filter((bridge): bridge is StoredBridge => bridge &&
    ["generic", "hermes", "openclaw"].includes(bridge.kind) && typeof bridge.id === "string" &&
    bridge.id.length > 0 && bridge.id !== "bond" && typeof bridge.displayName === "string" &&
    typeof bridge.config?.baseUrl === "string");
}

export function saveBridges(storage: Storage, bridges: StoredBridge[]): Promise<void> {
  // Serialize snapshots so a slow write cannot roll back a newer connection.
  const save = pending.then(async () => {
    if (Platform.OS === "web") {
      // Only native devices have a keystore. Browser credentials last for the session.
      await storage.setItem(LEGACY, bridges.filter(({ config }) => httpGateway(config.baseUrl)).map(({ id, kind, displayName, config }) => ({
        id, kind, displayName, config: { baseUrl: config.baseUrl, model: config.model },
      })));
    } else {
      await SecureStore.setItemAsync(VAULT, JSON.stringify(bridges));
      await storage.removeItem(LEGACY);
    }
  });
  pending = save.catch(() => {});
  return save;
}

export async function loadBridges(storage: Storage): Promise<StoredBridge[]> {
  const legacy = await storage.getItem(LEGACY);
  if (Platform.OS !== "web") {
    const raw = await SecureStore.getItemAsync(VAULT);
    if (raw != null) {
      let value: unknown;
      try { value = JSON.parse(raw); } catch { /* Recover from the previous store if one exists. */ }
      if (Array.isArray(value)) {
        if (legacy !== null) await storage.removeItem(LEGACY);
        return storedBridges(value);
      }
    }
  }
  if (!legacy) return [];
  // Keep the original if migration fails. A retry uses the vault once written.
  const bridges = storedBridges(legacy);
  await saveBridges(storage, bridges);
  return bridges;
}
