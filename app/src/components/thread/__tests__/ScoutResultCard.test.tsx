import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Linking, Text } from "react-native";
import { Polyline } from "react-native-svg";
import { MARKET_ATTRIBUTION } from "@/market/contracts";
import { makeNode } from "@/model/factory";
import type { Identity } from "@/model/node";
import { SCOUT_PROFILE } from "@/rooms/scout";
import recorded from "../../../../../server/test/contracts/agent-market-cards.json";
import screened from "../../../../../server/test/contracts/market-screen.json";
import { MessageNode } from "../MessageNode";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));

const scout: Identity = { did: SCOUT_PROFILE.did, displayName: "Scout", kind: "agent" };
let tree: ReactTestRenderer;

function renderResult(result: unknown, author = scout, isError = false) {
  const node = makeNode({
    type: "tool_result", roomId: "crew", parentId: "reply", lamport: 3, author,
    payload: { callId: "market-read", isError, content: [{ type: "text", text: JSON.stringify(result) }] },
  });
  act(() => {
    tree = create(<MessageNode row={{ node, depth: 6, hiddenCount: 0 }} streaming={false} onReply={() => {}} onToggleCollapse={() => {}} />);
  });
}

function texts(): string[] {
  return tree.root.findAllByType(Text).map((text) => text.props.children).filter((text) => typeof text === "string");
}

function disclosure() {
  const [button] = tree.root.findAll((node) => node.props.accessibilityRole === "button" &&
    typeof node.props.accessibilityState?.expanded === "boolean" && typeof node.props.onPress === "function");
  expect(button).toBeDefined();
  return button;
}

afterEach(() => {
  act(() => tree?.unmount());
  jest.restoreAllMocks();
});

const cases: [keyof typeof recorded, string[]][] = [
  ["token", ["Token quote", "Jupiter · JUP", "$0.19", "24h -4.67%", "Top pool: JUP / SOL · meteora"]],
  ["safety", ["Safety check", "badd: Caution", "The top pool has $1,827.60 in liquidity.", "The top pool is 19 minutes old."]],
  ["chart", ["Price history", "JUPy…DvCN · 1h candles", "Last close $0.19", "Over this period +0.50%"]],
  ["pools", ["Trending Solana pools", "Punch / SOL · pumpswap", "24h +857.32%", "TWO / SOL · pumpswap", "24h -67.52%"]],
  ["pnl", ["Wallet PnL", "7jN6…6cKb", "Realized: +$8.67M", "Unrealized: -$1.21M", "SOL: +$3.08M"]],
];

it.each(cases)("renders the recorded %s result with attribution and reversible tool details", (kind, expected) => {
  const link = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  const result = recorded[kind];
  renderResult(result);
  expect(texts()).toEqual(expect.arrayContaining([
    ...expected, "AGENT", "Unsigned", "Agent-reported. Not a signed on-chain receipt.",
    "Tool details", "As of 2026-12-11 12:30:00 UTC", MARKET_ATTRIBUTION.text,
  ]));
  if (kind === "chart" || kind === "token") {
    const series = kind === "chart" ? recorded.chart.card.candles : recorded.token.card.token.spark;
    expect(tree.root.findByType(Polyline).props.points.split(" ")).toHaveLength(series.length);
  }
  const credit = tree.root.findAllByType(Text).find((text) => text.props.children === MARKET_ATTRIBUTION.text)!;
  expect(credit.props.accessibilityRole).toBe("link");
  act(() => credit.props.onPress());
  expect(link).toHaveBeenCalledWith(MARKET_ATTRIBUTION.url);
  const raw = () => texts().find((text) => text.startsWith("{"));
  expect(raw()).toBeUndefined();
  expect(disclosure().props.accessibilityState.expanded).toBe(false);
  act(() => disclosure().props.onPress());
  expect(JSON.parse(raw()!)).toEqual(result);
  expect(disclosure().props.accessibilityState.expanded).toBe(true);
  act(() => disclosure().props.onPress());
  expect(raw()).toBeUndefined();
});

it("labels the selected screener preset and its stale snapshot time", () => {
  renderResult({ card: { ...screened, kind: "pools", pools: screened.pools.slice(0, 5), stale: true } });
  expect(texts()).toEqual(expect.arrayContaining(["High volume pools", "SLUSD / 92C · meteora", "Stale data as of 2026-12-11 12:30:00 UTC"]));
  expect(texts()).not.toContain("Trending Solana pools");
});

it("keeps significant digits on a sub-cent token in an older Scout reply", () => {
  const { card } = recorded.token;
  renderResult({ card: { ...card, token: { ...card.token, priceUsd: "0.0000123456" } } }, { ...scout, did: "did:bond:agent:@scout" });
  expect(texts()).toContain("$0.00001235");
});

it.each([
  [{ card: { ...recorded.pools.card, pools: [] } }, "No pools matched."],
  [{ card: { ...recorded.chart.card, candles: [] } }, "No candles in this period."],
  [{ card: { ...recorded.safety.card, symbol: null, verdict: "unknown", reasons: [] } }, "BDBq…pump: Unknown"],
])("renders an empty or unknown market result without inventing data", (result, label) => {
  renderResult(result);
  expect(texts()).toContain(label);
  expect(texts()).toContain(MARKET_ATTRIBUTION.text);
});

it.each([
  { result: { card: null, matches: [] } },
  { result: { card: { ...recorded.token.card, kind: "quote-v2" } } },
  { result: { card: { ...recorded.chart.card, candles: [[0, "x"]] } } },
  { result: { card: { ...recorded.pnl.card, attribution: { ...MARKET_ATTRIBUTION, url: "https://example.org" } } } },
  { result: recorded.token, isError: true },
  { result: recorded.token, author: { ...scout, kind: "human" as const } },
  { result: recorded.token, author: { ...scout, did: "did:bond:assistant", displayName: "Bond" } },
])("leaves unsupported, failed and unrelated results in the ordinary tool disclosure", ({ result, author, isError }) => {
  renderResult(result, author, isError);
  expect(texts()).not.toContain(MARKET_ATTRIBUTION.text);
  expect(texts()).toContain(isError ? "tool error" : "returned");
  act(() => disclosure().props.onPress());
  expect(texts().some((text) => text.startsWith("{"))).toBe(true);
});
