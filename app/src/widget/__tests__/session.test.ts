import { base64urlnopad } from "@scure/base";
import * as SecureStore from "expo-secure-store";
import prices from "../../../../server/test/contracts/market-prices.json";
import { setFetchImpl } from "../../bridge/net";
import { sessionMessage } from "../../bridge/session";
import { generateKeypair, verifyBytes } from "../../identity/keys";
import { createWidgetMarketClient } from "../session";

jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));

const base = "https://bond.example/v1";
const addresses = prices.prices.map((row) => row.address);
const saved = new Map<string, string>();

beforeEach(() => {
  saved.clear();
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => saved.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { saved.set(key, value); });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => { saved.delete(key); });
});
afterEach(() => setFetchImpl(null));

it("restores a device session across workers and signs a fresh challenge on expiry or rejection", async () => {
  const device = generateKeypair();
  const tokens: (string | undefined)[] = [];
  let challenges = 0;
  let rejectNext = false;
  setFetchImpl(async (url, init) => {
    if (url === `${base}/session/challenge`) return Response.json({ challenge: `challenge-${++challenges}` });
    if (url === `${base}/session`) {
      const { challenge, did, signature } = JSON.parse(init!.body!);
      expect(did).toBe(device.did);
      expect(challenge).toBe(`challenge-${challenges}`);
      expect(verifyBytes(base64urlnopad.decode(signature), sessionMessage(did, challenge), device.publicKey)).toBe(true);
      return Response.json({ token: `session-${challenges}`, expiresAt: Date.now() + 3_600_000 });
    }
    expect(url).toBe(`${base}/market/prices?addresses=${addresses.join(",")}`);
    tokens.push(init?.headers?.authorization);
    if (rejectNext) {
      rejectNext = false;
      return Response.json({}, { status: 401 });
    }
    return Response.json(prices);
  });

  const refresh = async () => (await createWidgetMarketClient(device, base)).prices(addresses);
  expect(await refresh()).toEqual(prices);
  const [[key, record]] = saved;
  expect(Object.keys(JSON.parse(record)).sort()).toEqual(["baseUrl", "did", "expiresAt", "token"]);
  await refresh();
  expect(challenges).toBe(1);
  saved.set(key, JSON.stringify({ ...JSON.parse(record), expiresAt: Date.now() - 1 }));
  await refresh();
  rejectNext = true;
  await refresh();
  expect(tokens).toEqual(["Bearer session-1", "Bearer session-1", "Bearer session-2", "Bearer session-2", "Bearer session-3"]);
  expect(challenges).toBe(3);
});

it.each(["different identity", "different gateway", "corrupt record"])("does not send a cached token for a %s", async (reason) => {
  const device = generateKeypair();
  const record = {
    token: "cached-session", expiresAt: Date.now() + 3_600_000,
    did: reason === "different identity" ? generateKeypair().did : device.did,
    baseUrl: reason === "different gateway" ? "https://other.example/v1" : base,
  };
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(reason === "corrupt record" ? "{" : JSON.stringify(record));
  const fetch = jest.fn(async () => Response.json({}, { status: 503 }));
  setFetchImpl(fetch);
  const client = await createWidgetMarketClient(device, base);
  await expect(client.prices(addresses)).rejects.toMatchObject({ code: "network", message: expect.stringContaining("Could not reach Bond") });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(`${base}/session/challenge`, expect.objectContaining({ method: "GET" }));
});
