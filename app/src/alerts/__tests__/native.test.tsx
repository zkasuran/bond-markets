import AsyncStorage from "@react-native-async-storage/async-storage";
import { base64urlnopad } from "@scure/base";
import * as BackgroundTask from "expo-background-task";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { defineTask } from "expo-task-manager";
import { AppState, Linking, Platform, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { ulid } from "ulidx";
import { bondGatewayBaseUrl, setFetchImpl } from "@/bridge/net";
import { invalidateSession } from "@/bridge/session";
import { generateKeypair } from "@/identity/keys";
import { signNode } from "@/identity/sign";
import { ALERT_KINDS, usesAlertWindow, type AlertKind } from "@/model/alert";
import inboxContract from "../../../../server/test/contracts/alerts-inbox.json";
import { expectSingleMarketCredit } from "../../../test/market-credit";
import { formatMarketTime, formatPriceUsd } from "@/market/format";
import "../background";
import { AlertDeliveryHost } from "../AlertDeliveryHost";
import { readAlertInbox, type AlertReceipt } from "../contracts";
import { alertTokenLink } from "../links";
import { ALERT_INBOX_TASK, enableAlertNotifications, getAlertNotificationAccess } from "../notifications";
import { alertNotificationsEnabled, setAlertNotificationsEnabled } from "../preferences";
import { receiveSyncedAlert, useAlertBanner } from "../runtime";

const mockPush = jest.fn();
let mockNavigationReady = true;
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useRootNavigationState: () => mockNavigationReady ? { key: "root" } : undefined,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true, default: require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
}));
jest.mock("expo-background-task", () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 }, BackgroundTaskStatus: { Available: 2 },
  getStatusAsync: jest.fn(async () => 2), registerTaskAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn() }));
jest.mock("expo-haptics", () => ({ NotificationFeedbackType: { Success: "success" }, notificationAsync: jest.fn(async () => {}) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { NONE: 0, HIGH: 4 }, AndroidNotificationVisibility: { PRIVATE: 0 }, IosAuthorizationStatus: { PROVISIONAL: 3 },
  DEFAULT_ACTION_IDENTIFIER: "tap", setNotificationHandler: jest.fn(), setNotificationChannelAsync: jest.fn(),
  getPermissionsAsync: jest.fn(), requestPermissionsAsync: jest.fn(), getNotificationChannelAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(), useLastNotificationResponse: jest.fn(), clearLastNotificationResponse: jest.fn(),
}));

const denied = { granted: false, canAskAgain: true, expires: "never", status: "undetermined" } as Notifications.NotificationPermissionsStatus;
const granted = { ...denied, granted: true, status: "granted" } as Notifications.NotificationPermissionsStatus;
const readPermissions = jest.mocked(Notifications.getPermissionsAsync);
const requestPermissions = jest.mocked(Notifications.requestPermissionsAsync);
const register = jest.mocked(BackgroundTask.registerTaskAsync);
const schedule = jest.mocked(Notifications.scheduleNotificationAsync);
const [taskName, task] = jest.mocked(defineTask).mock.calls[0];
const entry = readAlertInbox(inboxContract, 0).entries[0];

let originalState: typeof AppState.currentState;
beforeEach(async () => {
  originalState = AppState.currentState;
  jest.replaceProperty(Platform, "OS", "android");
  await AsyncStorage.clear();
  readPermissions.mockReset().mockResolvedValue(denied);
  requestPermissions.mockReset().mockResolvedValue(denied);
  jest.mocked(Notifications.getNotificationChannelAsync).mockReset().mockResolvedValue(null);
  register.mockClear();
  schedule.mockClear();
  mockPush.mockClear();
  jest.mocked(Notifications.clearLastNotificationResponse).mockClear();
  jest.mocked(Haptics.notificationAsync).mockClear();
  useAlertBanner.setState({ notice: null });
  invalidateSession();
});

afterEach(() => {
  setFetchImpl(null);
  AppState.currentState = originalState;
  jest.restoreAllMocks();
});

it("creates the Android channel before the first prompt and respects denial on subsequent creates", async () => {
  expect(await getAlertNotificationAccess()).toBe("prompt");
  expect(requestPermissions).not.toHaveBeenCalled();
  expect(await enableAlertNotifications("first-create")).toBe("prompt");
  expect(await enableAlertNotifications("first-create")).toBe("prompt");
  const channel = jest.mocked(Notifications.setNotificationChannelAsync);
  expect(channel).toHaveBeenCalledWith("price-alerts", expect.objectContaining({ name: "Price alerts", enableVibrate: true }));
  expect(channel.mock.invocationCallOrder[0]).toBeLessThan(requestPermissions.mock.invocationCallOrder[0]);
  expect(requestPermissions).toHaveBeenCalledTimes(1);
  expect(register).not.toHaveBeenCalled();

  requestPermissions.mockResolvedValueOnce(granted);
  expect(await enableAlertNotifications("explicit")).toBe("enabled");
  expect(register).toHaveBeenCalledWith(ALERT_INBOX_TASK, { minimumInterval: 15 });
  expect(taskName).toBe(ALERT_INBOX_TASK);
});

it("uses an existing grant or opens settings after a permanent denial", async () => {
  readPermissions.mockResolvedValueOnce(granted);
  expect(await enableAlertNotifications("first-create")).toBe("enabled");
  expect(requestPermissions).not.toHaveBeenCalled();
  expect(register).toHaveBeenCalledTimes(1);

  readPermissions.mockResolvedValue({ ...denied, canAskAgain: false });
  const settings = jest.spyOn(Linking, "openSettings").mockResolvedValue();
  expect(await enableAlertNotifications("first-create")).toBe("settings");
  expect(settings).not.toHaveBeenCalled();
  expect(await enableAlertNotifications("explicit")).toBe("settings");
  expect(settings).toHaveBeenCalledTimes(1);
  expect(requestPermissions).not.toHaveBeenCalled();
});

function wireInbox(signer: ReturnType<typeof generateKeypair>, inbox = inboxContract as unknown) {
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(base64urlnopad.encode(signer.secretKey));
  const reads: number[] = [];
  setFetchImpl(async (url, init) => {
    const target = new URL(url);
    if (target.pathname === "/v1/session/challenge") return Response.json({ challenge: "test-challenge" });
    if (target.pathname === "/v1/session") return Response.json({ token: "test-device-session", expiresAt: Date.now() + 3_600_000 });
    expect(target.pathname).toBe("/v1/alerts/inbox");
    expect(init?.headers?.authorization).toBe("Bearer test-device-session");
    const since = Number(target.searchParams.get("since"));
    reads.push(since);
    return Response.json(since === 0 ? inbox : { entries: [], nextSince: since });
  });
  return reads;
}

const runTask = () => task({ data: {}, error: null, executionInfo: { eventId: "test", taskName } });

it("loads a stored signer in the task, schedules once and resumes at the saved cursor", async () => {
  readPermissions.mockResolvedValue(granted);
  const reads = wireInbox(generateKeypair());
  expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Success);
  expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Success);
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  expect(requestPermissions).not.toHaveBeenCalled();
  expect(reads).toEqual([0, entry.cursor]);
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({
    identifier: `bond-alert:${entry.node.id}`,
    trigger: { channelId: "price-alerts" },
    content: expect.objectContaining({ data: { url: alertTokenLink(entry.node.payload.token, entry.node.roomId) } }),
  }));
});

it.each(["active", "background"] as const)("deduplicates a %s sync delivery against the inbox task", async (state) => {
  const signer = generateKeypair();
  wireInbox(signer);
  readPermissions.mockResolvedValue(granted);
  AppState.currentState = state;
  await receiveSyncedAlert(entry.node, signer.did, bondGatewayBaseUrl());
  if (state === "active") {
    expect(useAlertBanner.getState().notice).toEqual(entry.node);
    expect(Haptics.notificationAsync).toHaveBeenCalledWith("success");
    expect(schedule).not.toHaveBeenCalled();
  } else {
    expect(useAlertBanner.getState().notice).toBeNull();
    expect(schedule).toHaveBeenCalledTimes(1);
  }
  expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Success);
  expect(schedule).toHaveBeenCalledTimes(state === "active" ? 0 : 1);
});

function receiptOf(kind: AlertKind, cursor: number): AlertReceipt {
  const agent = generateKeypair();
  const node: AlertReceipt = { ...entry.node, id: ulid(cursor), author: { ...entry.node.author, did: agent.did },
    payload: { ...entry.node.payload, kind, windowMinutes: usesAlertWindow(kind) ? 15 : null } };
  return { ...node, sig: signNode(node, agent.secretKey) };
}

it.each(ALERT_KINDS)("mutes %s on the phone and in the foreground without replaying old receipts", async (kind) => {
  const signer = generateKeypair();
  const nextKind = ALERT_KINDS.find((candidate) => candidate !== kind)!;
  const foreground = receiptOf(kind, entry.cursor - 1);
  const muted = receiptOf(kind, entry.cursor);
  const allowed = receiptOf(nextKind, entry.cursor + 1);
  const nextSince = entry.cursor + 1;
  const reads = wireInbox(signer, { entries: [{ cursor: entry.cursor, node: muted }, { cursor: nextSince, node: allowed }], nextSince });
  await setAlertNotificationsEnabled(kind, false);
  expect(await alertNotificationsEnabled(kind)).toBe(false);
  expect(await alertNotificationsEnabled(nextKind)).toBe(true);
  readPermissions.mockResolvedValue(granted);

  AppState.currentState = "active";
  await receiveSyncedAlert(foreground, signer.did, bondGatewayBaseUrl());
  expect(useAlertBanner.getState().notice).toBeNull();
  expect(Haptics.notificationAsync).not.toHaveBeenCalled();
  expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Success);
  expect(schedule.mock.calls.map(([request]) => request.identifier)).toEqual([`bond-alert:${allowed.id}`]);

  await setAlertNotificationsEnabled(kind, true);
  expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Success);
  expect(reads).toEqual([0, nextSince]);
  const future = receiptOf(kind, nextSince + 1);
  await receiveSyncedAlert(future, signer.did, bondGatewayBaseUrl());
  expect(useAlertBanner.getState().notice).toEqual(future);
});

it("routes a notification tap when the app's navigator becomes ready", async () => {
  const { node } = entry;
  jest.mocked(Notifications.useLastNotificationResponse).mockReturnValue({
    actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
    notification: { date: Date.parse(node.createdAt), request: {
      identifier: `bond-alert:${node.id}`, trigger: { type: "unknown" },
      content: { title: "Price alert", subtitle: null, body: null, data: { url: alertTokenLink(node.payload.token, node.roomId) },
        sound: "default", categoryIdentifier: null, threadIdentifier: null },
    } },
  });
  mockNavigationReady = false;
  let tree: ReactTestRenderer;
  await act(async () => { tree = create(<AlertDeliveryHost />); });
  expect(mockPush).not.toHaveBeenCalled();
  mockNavigationReady = true;
  await act(async () => tree.update(<AlertDeliveryHost />));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/token/[address]", params: { address: node.payload.token, room: node.roomId } });
  expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
});

it.each([null, {}, { identifier: "bond-alert:unknown" }, { identifier: `bond-alert:${entry.node.id}`, content: { data: { url: "/wallet" } } }])(
  "ignores an incomplete or unrelated notification tap %#", async (request) => {
    jest.mocked(Notifications.useLastNotificationResponse).mockReturnValue({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER, notification: { request },
    } as unknown as ReturnType<typeof Notifications.useLastNotificationResponse>);
    let tree: ReactTestRenderer;
    await act(async () => { tree = create(<AlertDeliveryHost />); });
    expect(mockPush).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  },
);

it("shows the measured price time and one credit in the foreground alert", async () => {
  const { payload } = entry.node;
  useAlertBanner.setState({ notice: entry.node });
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(<AlertDeliveryHost />); });
    expect(tree!.root.findAllByType(Text).map(({ props }) => props.children)).toEqual(expect.arrayContaining([
      `${payload.token.slice(0, 6)}…${payload.token.slice(-4)} · ${formatPriceUsd(payload.priceUsd)}`,
      `As of ${formatMarketTime(payload.asOf)}`,
    ]));
    expectSingleMarketCredit(tree!.root);
  } finally {
    await act(async () => tree?.unmount());
  }
});
