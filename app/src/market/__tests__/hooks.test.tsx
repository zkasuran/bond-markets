import { QueryClient, QueryClientProvider, type QueryObserverOptions } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Linking, Text } from "react-native";
import prices from "../../../../server/test/contracts/market-prices.json";
import token from "../../../../server/test/contracts/market-token.json";
import safety from "../../../../server/test/contracts/market-safety.json";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { generateKeypair } from "../../identity/keys";
import { useBond } from "../../state/store";
import { useMarketPrices, useMarketSafety, useMarketToken } from "../hooks";
import { PoweredByCoingecko } from "../PoweredByCoingecko";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

afterEach(() => {
  setFetchImpl(null);
  invalidateSession();
  useBond.setState({ identity: null, secretKey: null });
});

it("waits for the device, shares a sorted batch and gives each response its own freshness window", async () => {
  const gateway = bondGatewayBaseUrl();
  const mints = prices.prices.map(({ address }) => address);
  const mint = token.token.address;
  const responses = new Map<string, object>([
    [`${gateway}/market/prices?addresses=${mints.join(",")}`, prices],
    [`${gateway}/market/token/${mint}`, token],
    [`${gateway}/market/token/${safety.address}/safety`, safety],
  ]);
  const requested: string[] = [];
  const fetch = jest.fn(async (url: string) => {
    if (url === `${gateway}/session/challenge`) return Response.json({ challenge: "test" });
    if (url === `${gateway}/session`) return Response.json({ token: "test-session", expiresAt: Date.now() + 3_600_000 });
    requested.push(url);
    const response = responses.get(url);
    if (!response) throw new Error(`Unexpected read: ${url}`);
    return Response.json(response);
  });
  setFetchImpl(fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });

  function Screen() {
    useMarketPrices(mints);
    useMarketPrices([mint, ...[...mints].reverse()]);
    useMarketToken(mint);
    useMarketSafety(safety.address);
    useMarketToken();
    return null;
  }

  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = create(<QueryClientProvider client={queryClient}><Screen /></QueryClientProvider>);
  });
  try {
    expect(fetch).not.toHaveBeenCalled();
    const { did, secretKey } = generateKeypair();
    await act(async () => {
      useBond.setState({ identity: { did, kind: "human", displayName: "Device" }, secretKey });
    });
    const entries = [
      { key: ["prices", mints], fixture: prices, staleTime: 15_000 },
      { key: ["token", mint], fixture: token, staleTime: 60_000 },
      { key: ["safety", safety.address], fixture: safety, staleTime: 300_000 },
    ];
    const cache = queryClient.getQueryCache();
    for (const { key, fixture, staleTime } of entries) {
      const query = cache.find({ queryKey: ["market", gateway, did, ...key] });
      expect(query).toBeDefined();
      await act(async () => { await query?.promise; });
      expect(query?.state.data).toStrictEqual(fixture);
      expect((query?.options as QueryObserverOptions).staleTime).toBe(staleTime);
    }
    expect([...requested].sort()).toEqual([...responses.keys()].sort());
    expect(fetch).toHaveBeenCalledTimes(5);
  } finally {
    await act(async () => tree?.unmount());
    queryClient.clear();
  }
});

it("opens the Coingecko attribution URL when the accessible link is pressed", async () => {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(<PoweredByCoingecko />); });
    const link = tree!.root.findByType(Text);
    expect(link.props.accessibilityRole).toBe("link");
    expect(link.props.children).toBe(token.attribution.text);
    await act(async () => { link.props.onPress(); });
    expect(open).toHaveBeenCalledWith(token.attribution.url);
  } finally {
    await act(async () => tree?.unmount());
    open.mockRestore();
  }
});
