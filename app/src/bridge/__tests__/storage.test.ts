import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { generateKeypair } from "../../identity/keys";
import { MemoryStorage } from "../../store/memory";
import { loadBridges, saveBridges, type StoredBridge } from "../storage";

jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));

const original = Platform.OS;
const vault = new Map<string, string>();
beforeEach(() => {
  vault.clear();
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => vault.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { vault.set(key, value); });
});
afterEach(() => { Platform.OS = original; });

function bridge(): StoredBridge {
  return { id: "hermes-room", kind: "hermes", displayName: "Hermes",
    config: { baseUrl: "https://bond.example/hermes", model: "local", apiKey: generateKeypair().did, headers: { authorization: "local-test" } } };
}

it("migrates saved credentials before removing their plaintext copy and retains the agent bridge id", async () => {
  Platform.OS = "android";
  const storage = new MemoryStorage();
  const saved = [bridge()];
  await storage.setItem("bond.bridges", saved);
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("locked"));
  await expect(loadBridges(storage)).rejects.toThrow("locked");
  expect(await storage.getItem("bond.bridges")).toEqual(saved);
  expect(await loadBridges(storage)).toEqual(saved);
  expect(await storage.getItem("bond.bridges")).toBeNull();
  expect(await loadBridges(storage)).toEqual(saved);
});

it("stores only display settings in a browser", async () => {
  Platform.OS = "web";
  const storage = new MemoryStorage();
  const saved = bridge();
  const old = { ...saved, id: "old", config: { baseUrl: "https://bond.example/bridge?key=fixture" } };
  await saveBridges(storage, [saved, old]);
  expect(await storage.getItem("bond.bridges")).toEqual([{ ...saved, config: { baseUrl: saved.config.baseUrl, model: "local" } }]);
  expect(vault.size).toBe(0);
});

it("ignores unknown adapters and reserved ids when restoring a legacy list", async () => {
  Platform.OS = "android";
  const storage = new MemoryStorage();
  const saved = bridge();
  await storage.setItem("bond.bridges", [null, { ...saved, id: "bond" }, { ...saved, kind: "unknown" }, saved]);
  expect(await loadBridges(storage)).toEqual([saved]);
});

it("recovers a saved runtime from the old store when the vault record is unreadable", async () => {
  Platform.OS = "android";
  const storage = new MemoryStorage();
  const saved = [bridge()];
  await storage.setItem("bond.bridges", saved);
  jest.mocked(SecureStore.getItemAsync).mockResolvedValueOnce("incomplete");
  expect(await loadBridges(storage)).toEqual(saved);
  expect(await loadBridges(storage)).toEqual(saved);
  expect(await storage.getItem("bond.bridges")).toBeNull();
});
