import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { AlertReceiptCard } from "@/alerts/AlertReceiptCard";
import { readAlertInbox } from "@/alerts/contracts";
import { TokenCardOffer } from "@/components/thread/TokenCardOffer";
import { tokenCardSnapshot } from "@/model/token-card";
import inbox from "../../../../server/test/contracts/alerts-inbox.json";
import search from "../../../../server/test/contracts/market-search.json";
import skr from "../../../../server/test/contracts/market-token-skr.json";
import token from "../../../../server/test/contracts/market-token.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";
import { readMarketSearch, readMarketToken } from "../contracts";
import { formatMarketTime, formatPriceUsd } from "../format";
import { InlineMarketTokenList, MarketTokenList } from "../MarketTokenList";
import { MarketTokenRow, type MarketRowToken } from "../MarketTokenRow";
import { SkrMarketCard } from "../SkrMarketCard";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

const { results, asOf } = readMarketSearch(search);
const jup = results.find(({ symbol }) => symbol === "JUP")!;
const section = {
  key: "search", label: "Token search", items: [{ key: jup.address, token: jup }], empty: "No matches", asOf,
};
const row = (token: MarketRowToken, key = token.address) => <MarketTokenRow key={key} token={token} onShare={jest.fn()}
  action={{ label: "Watch token", icon: "star", onPress: jest.fn() }} />;
const posted = tokenCardSnapshot(readMarketToken(token))!;
const tick = readAlertInbox(inbox, 0).entries[0].node;

function SkrFixture() {
  // This test exercises the data block with a recorded response and no network.
  const quote = useQuery({ queryKey: ["skr"], initialData: readMarketToken(skr), enabled: false });
  return <SkrMarketCard quote={quote} />;
}

const cases: [string, () => ReactElement, string, string][] = [
  ["market list", () => <MarketTokenList sections={[section]} header={<View />} footer={<View />} refreshing={false}
    onRefresh={jest.fn()} renderToken={row} />, jup.symbol!, formatMarketTime(asOf)],
  ["inline search", () => <InlineMarketTokenList section={section} renderRow={row} />, jup.symbol!, formatMarketTime(asOf)],
  ["SKR summary", () => <SkrFixture />, formatPriceUsd(skr.token.priceUsd, "en-US"), formatMarketTime(skr.asOf)],
  ["token offer", () => <TokenCardOffer sending={false} error={null} offer={{
    offered: true, mint: posted.address, snapshot: posted, cachedQuote: undefined, hint: undefined,
    dismiss: jest.fn(), reset: jest.fn(), retry: jest.fn(), atSend: async () => posted,
  }} />, formatPriceUsd(posted.snapshotPriceUsd, "en-US"), formatMarketTime(posted.snapshotAt)],
  ["alert receipt", () => <AlertReceiptCard payload={tick.payload} roomId={tick.roomId} />,
    formatPriceUsd(tick.payload.priceUsd, "en-US"), formatMarketTime(tick.payload.asOf)],
];

it.each(cases)("shows one clickable credit and the source time for %s", async (_name, render, value, time) => {
  const queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(<QueryClientProvider client={queries}>{render()}</QueryClientProvider>); });
    const text = tree!.root.findAllByType(Text).flatMap(({ props }) => props.children).join(" ");
    expect(text).toContain(value);
    expect(text).toContain(time);
    expectSingleMarketCredit(tree!.root);
  } finally {
    await act(async () => tree?.unmount());
    queries.clear();
  }
});
