import { Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import fixture from "../../../../../server/test/contracts/market-safety.json";
import { generateKeypair } from "@/identity/keys";
import { readMarketSafety } from "@/market/contracts";
import type { BondNode } from "@/model/node";
import { safetyCardSnapshot, type SafetyLevel } from "@/model/safety-card";
import { createSignedNode } from "@/state/engine";
import { expectSingleMarketCredit } from "../../../../test/market-credit";
import { MessageNode } from "../MessageNode";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
const mockPush = jest.fn();
const report = readMarketSafety(fixture);
let tree: ReactTestRenderer;

function signed(verdict: SafetyLevel) {
  const { did, secretKey } = generateKeypair();
  return createSignedNode({
    roomId: "room", parentId: null, lamport: 1, author: { did, kind: "human", displayName: "Mira" },
    type: "safety_card", payload: safetyCardSnapshot({
      ...report, verdict, stale: verdict === "unknown", reasons: [
        { code: "honeypot", level: verdict, text: "Can this token be sold?", value: null }, ...report.reasons.slice(0, 2),
      ],
    })!,
  }, secretKey);
}

function renderNode(node: BondNode) {
  act(() => {
    tree = create(<MessageNode row={{ node, depth: 0, hiddenCount: 0 }} streaming={false} onReply={jest.fn()} onToggleCollapse={jest.fn()} />);
  });
}

function text() {
  return tree.root.findAllByType(Text).flatMap(({ props }) => props.children).join(" ");
}

afterEach(() => {
  act(() => tree?.unmount());
  mockPush.mockClear();
});

it.each(["ok", "caution", "danger", "unknown"] as const)("renders a signed %s safety card in the room", (verdict) => {
  renderNode(signed(verdict));
  for (const expected of ["Shared safety check", "Mira", "Verified", verdict.toUpperCase(), "Can this token be sold?", fixture.attribution.text]) {
    expect(text()).toContain(expected);
  }
  expect(text()).toContain(verdict === "unknown" ? "Cached check from" : "Checked at");
  expect(text()).toContain(new Date(fixture.asOf).toLocaleString());
  expectSingleMarketCredit(tree.root);
  expect(text()).not.toContain(fixture.reasons[0].text);
  const expand = tree.root.findAllByProps({ testID: "safety-card-toggle-reasons" }).find(({ props }) => typeof props.onPress === "function");
  expect(expand).toBeDefined();
  act(() => expand!.props.onPress());
  expect(text()).toContain("Show fewer checks");
  expect(text()).toContain(fixture.reasons[0].text);
  expect(text()).toContain(fixture.reasons[1].text);
  const liveCheck = tree.root.findAllByType(Text).find((node) => node.props.children === "Open current safety check");
  act(() => liveCheck!.props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: report.address, section: "safety" } });
});

it("withholds the safety verdict from an altered node", () => {
  const node = signed("danger");
  renderNode({ ...node, payload: { ...node.payload, verdict: "ok" } });
  expect(text()).toContain("Safety check unavailable.");
  expect(text()).not.toContain("OK");
  expect(text()).not.toContain("Shared safety check");
});
