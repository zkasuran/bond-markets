import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { TextInput } from "react-native";
import TokenScreen from "@/app/token/[address]";
import { setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { Button } from "@/components/ui/Button";
import { generateKeypair } from "@/identity/keys";
import { useBond } from "@/state/store";
import createContract from "../../../../server/test/contracts/alerts-create.json";
import deleteContract from "../../../../server/test/contracts/alerts-delete.json";
import listContract from "../../../../server/test/contracts/alerts-list.json";
import candles from "../../../../server/test/contracts/market-ohlcv.json";
import safety from "../../../../server/test/contracts/market-safety-jup.json";
import tokenContract from "../../../../server/test/contracts/market-token.json";
import trades from "../../../../server/test/contracts/market-trades.json";
import { enableAlertNotifications } from "../notifications";

let mockParams: { address: string; room?: string; roomId?: string };
jest.mock("expo-router", () => ({ useLocalSearchParams: () => mockParams, useRouter: () => ({}) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("../notifications", () => ({
  getAlertNotificationAccess: jest.fn(async () => "prompt"),
  enableAlertNotifications: jest.fn(async () => "prompt"),
}));

const initial = useBond.getInitialState();
const crew = { id: createContract.rule.room, title: "Crew", createdAt: createContract.rule.createdAt };
const tokenPath = `/v1/market/token/${createContract.rule.token}`;
let tree: ReactTestRenderer;
let cache: QueryClient;
let rules: typeof listContract.rules;
let writes: { method: string; path: string; body: unknown }[];
let acceptCreate: boolean;

beforeEach(() => {
  const signer = generateKeypair();
  useBond.setState({ ready: true, secretKey: signer.secretKey, identity: { did: signer.did, displayName: "Mira", kind: "human" },
    rooms: [{ ...crew, id: "other", title: "Other room" }, crew] });
  invalidateSession();
  rules = [...listContract.rules];
  writes = [];
  acceptCreate = true;
  jest.mocked(enableAlertNotifications).mockClear();
  cache = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  setFetchImpl(async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v1/session/challenge") return Response.json({ challenge: "test-challenge" });
    if (pathname === "/v1/session") return Response.json({ token: "test-device-session", expiresAt: Date.now() + 3_600_000 });
    expect(init?.headers?.authorization).toBe("Bearer test-device-session");
    if (pathname === tokenPath) return Response.json(tokenContract);
    if (pathname === `${tokenPath}/ohlcv`) return Response.json(candles);
    if (pathname === `${tokenPath}/safety`) return Response.json(safety);
    if (pathname === `${tokenPath}/trades`) return Response.json(trades);
    if (pathname === "/v1/alerts" && init?.method === "GET") {
      expect(searchParams.get("room")).toBe(crew.id);
      return Response.json({ rules });
    }
    const body = init?.body ? JSON.parse(init.body) : null;
    writes.push({ method: init?.method ?? "GET", path: pathname, body });
    if (pathname === "/v1/alerts" && init?.method === "POST") {
      if (!acceptCreate) return Response.json({ error: "Unavailable" }, { status: 503 });
      const rule = { ...createContract.rule, ...body, id: "new-alert" };
      rules = [...rules, rule];
      return Response.json({ rule }, { status: 201 });
    }
    if (pathname === "/v1/alerts/new-alert" && init?.method === "DELETE") {
      rules = rules.filter((rule) => rule.id !== "new-alert");
      return Response.json(deleteContract);
    }
    throw new Error(`Unexpected ${init?.method}: ${pathname}`);
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  cache.clear();
  setFetchImpl(null);
  useBond.setState(initial, true);
});

function button(title: string, testID?: string) {
  const found = tree.root.findAllByType(Button).find((item) => item.props.title === title && (!testID || item.props.testID === testID));
  expect(found).toBeDefined();
  return found!;
}

const press = (title: string, testID?: string) => act(async () => button(title, testID).props.onPress());
const fill = (label: string, value: string) => act(async () => {
  tree.root.findAllByType(TextInput).find((item) => item.props.accessibilityLabel === label)!.props.onChangeText(value);
});

async function until(check: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("The alert sheet did not reach the expected state");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}

it.each(["room", "roomId"])("opens the token's room from %s, lists its rules and prompts only after a successful create", async (param) => {
  mockParams = { address: createContract.rule.token, [param]: crew.id };
  await act(async () => { tree = create(<QueryClientProvider client={cache}><TokenScreen /></QueryClientProvider>); });
  await press("Set alert");
  await until(() => tree.root.findAllByType(Button).some((item) => item.props.testID === `remove-alert-${createContract.rule.id}`));
  expect(enableAlertNotifications).not.toHaveBeenCalled();

  const move = tree.root.findAllByProps({ accessibilityLabel: "Price move" }).find((item) => typeof item.props.onPress === "function")!;
  await act(async () => move.props.onPress());
  await fill("Threshold (%)", "5.1");
  await fill("Window in minutes", "61");
  await press("Create alert");
  expect(JSON.stringify(tree.toJSON())).toContain("Enter a whole number from 1 to 60 minutes.");
  expect(writes).toHaveLength(0);

  acceptCreate = false;
  await fill("Window in minutes", "20");
  await press("Create alert");
  await until(() => JSON.stringify(tree.toJSON()).includes("Could not reach Bond"));
  expect(enableAlertNotifications).not.toHaveBeenCalled();

  acceptCreate = true;
  await press("Create alert");
  await until(() => JSON.stringify(tree.toJSON()).includes("Price moves 5.1% in 20 min"));
  expect(writes[1]).toEqual({ method: "POST", path: "/v1/alerts", body: {
    room: crew.id, token: mockParams.address, kind: "move_pct", threshold: "5.1", windowMinutes: 20,
  } });
  expect(enableAlertNotifications).toHaveBeenCalledTimes(1);
  expect(enableAlertNotifications).toHaveBeenCalledWith("first-create");

  await press("Remove", "remove-alert-new-alert");
  await until(() => JSON.stringify(tree.toJSON()).includes("Alert removed."));
  expect(writes[2]).toEqual({ method: "DELETE", path: "/v1/alerts/new-alert", body: null });
  expect(JSON.stringify(tree.toJSON())).not.toContain("Price moves 5.1% in 20 min");
});
