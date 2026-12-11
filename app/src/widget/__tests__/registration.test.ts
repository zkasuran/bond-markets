import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";
import { QueryClient } from "@tanstack/react-query";
import * as launcher from "react-native-android-widget";
import { buildWidgetTree, type WidgetTree } from "react-native-android-widget/src/api/build-widget-tree";
import contract from "../../../../server/test/contracts/market-prices.json";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { loadOrCreateIdentity } from "../../identity/storage";
import { useBond } from "../../state/store";
import { createStorage, MemoryStorage } from "../../store";

jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("../../store", () => ({ ...jest.requireActual("../../store"), createStorage: jest.fn() }));
jest.mock("react-native-android-widget", () => ({
  ...jest.requireActual("react-native-android-widget"), registerWidgetTaskHandler: jest.fn(),
  getWidgetInfo: jest.fn(), requestWidgetUpdateById: jest.fn(),
}));

const info: launcher.WidgetInfo = {
  widgetName: "BondWatchlist", widgetId: 7, width: 140, height: 125,
  screenInfo: { screenWidthDp: 360, screenHeightDp: 720, density: 2, densityDpi: 320, fontScale: 1 },
};

function texts(tree: WidgetTree): string[] {
  const { text } = tree.props as { text?: string };
  return [...(text ? [text] : []), ...(tree.children ?? []).flatMap(texts)];
}

function shown(frame: launcher.WidgetRepresentation) {
  if (!("light" in frame)) throw new Error("Missing light theme");
  return texts(buildWidgetTree(frame.light));
}

it("registers a cold worker and redraws the launcher's own list after a committed Market tab edit", async () => {
  const storage = new MemoryStorage();
  const secure = new Map<string, string>();
  jest.mocked(createStorage).mockReturnValue(storage);
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => secure.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { secure.set(key, value); });
  const noNetwork = jest.fn();
  setFetchImpl(noNetwork);

  const previous = useBond.getState();
  const queries = new QueryClient();
  const { observeWatchlistWidgets } = jest.requireActual<typeof import("../register.android")>("../register.android");
  expect(launcher.registerWidgetTaskHandler).toHaveBeenCalledTimes(1);
  const [[handler]] = jest.mocked(launcher.registerWidgetTaskHandler).mock.calls;
  const renderWidget = jest.fn<void, [launcher.WidgetRepresentation]>();
  const update = () => handler({ widgetInfo: info, widgetAction: "WIDGET_UPDATE", renderWidget });
  let unsubscribe: (() => void) | undefined;
  try {
    await update();
    expect(shown(renderWidget.mock.lastCall![0])).toContain("Open Bond to set up your watchlist");
    expect(secure.size).toBe(0);
    expect(noNetwork).not.toHaveBeenCalled();

    const { identity, secretKey } = await loadOrCreateIdentity();
    const jup = contract.prices[1];
    useBond.setState({ identity, secretKey, ready: true, storage, personalWatchlist: [] });
    jest.mocked(launcher.getWidgetInfo).mockImplementation(async (name) => name === info.widgetName ? [info] : []);
    let nextFrame = Promise.withResolvers<launcher.WidgetRepresentation>();
    jest.mocked(launcher.requestWidgetUpdateById).mockImplementation(async (draw) => {
      nextFrame.resolve(await draw.renderWidget(info));
    });
    const lifecycle = jest.spyOn(AppState, "addEventListener");
    unsubscribe = observeWatchlistWidgets(useBond, queries);
    expect(shown(await nextFrame.promise)).toContain("Add tokens to your watchlist");
    expect(noNetwork).not.toHaveBeenCalled();

    const requests: string[] = [];
    setFetchImpl(async (input, init) => {
      const url = new URL(input);
      requests.push(url.pathname);
      if (url.pathname === "/v1/session/challenge") return Response.json({ challenge: "widget-boot" });
      if (url.pathname === "/v1/session") return Response.json({ token: "worker-token", expiresAt: Date.now() + 3_600_000 });
      expect(url.pathname).toBe("/v1/market/prices");
      expect(url.searchParams.get("addresses")).toBe(jup.address);
      expect(init?.headers?.authorization).toBe("Bearer worker-token");
      return Response.json({ ...contract, prices: [jup] });
    });
    nextFrame = Promise.withResolvers();
    await useBond.getState().setPersonalWatch({ action: "add", address: jup.address, symbol: "JUP" });
    expect(shown(await nextFrame.promise)).toContain("JUP");
    await update();
    expect(shown(renderWidget.mock.lastCall![0])).toContain("-4.67%");
    expect(requests).toEqual(["/v1/session/challenge", "/v1/session", "/v1/market/prices", "/v1/market/prices"]);

    nextFrame = Promise.withResolvers();
    const [[, appStateChanged]] = lifecycle.mock.calls;
    appStateChanged("background");
    expect(shown(await nextFrame.promise)).toContain("-4.67%");
    expect(requests).toHaveLength(5);

    const updated = { ...contract, asOf: "2026-12-11T12:45:00.000Z", prices: [{ ...jup, change24hPct: "1.23" }] };
    const key = ["market", bondGatewayBaseUrl(), identity.did, "prices", [jup.address]];
    const draws = jest.mocked(launcher.requestWidgetUpdateById).mock.calls.length;
    queries.setQueryData(["market", bondGatewayBaseUrl(), "another-device", "prices", [jup.address]], updated);
    queries.setQueryData(["market", bondGatewayBaseUrl(), identity.did, "prices", [contract.prices[0].address]], updated);
    queries.setQueryData(key, { prices: "corrupt" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(launcher.requestWidgetUpdateById).toHaveBeenCalledTimes(draws);
    nextFrame = Promise.withResolvers();
    queries.setQueryData(key, updated);
    expect(shown(await nextFrame.promise)).toContain("+1.23%");
    expect(requests).toHaveLength(5);

    setFetchImpl(async () => { throw new Error("offline"); });
    await update();
    expect(shown(renderWidget.mock.lastCall![0])).toContain("Saved 2026-12-11 12:45Z");
    nextFrame = Promise.withResolvers();
    await useBond.getState().setPersonalWatch({ action: "remove", address: jup.address });
    expect(shown(await nextFrame.promise)).toContain("Add tokens to your watchlist");
  } finally {
    unsubscribe?.();
    queries.clear();
    jest.restoreAllMocks();
    useBond.setState(previous);
    setFetchImpl(null);
  }
});
