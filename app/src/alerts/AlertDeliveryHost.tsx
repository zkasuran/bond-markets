import { useEffect, useRef } from "react";
import { AppState, Pressable, View } from "react-native";
import { useRootNavigationState, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Notifications from "expo-notifications";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { formatMarketTime, formatPriceUsd } from "@/market/format";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { alertConditionText } from "./description";
import { alertTokenRoute, readAlertTokenLink } from "./links";
import { getAlertNotificationAccess, hasPhoneNotifications, isAlertNotification, registerAlertInbox } from "./notifications";
import { pollAlertInbox, useAlertBanner } from "./runtime";

const INBOX_REFRESH_MS = 60_000;
const BANNER_DURATION_MS = 9_000;

function NotificationRoute() {
  const router = useRouter();
  const navigationReady = !!useRootNavigationState()?.key;
  const response = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);

  useEffect(() => {
    if (!navigationReady || response?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const request = response.notification?.request;
    if (!isAlertNotification(request?.identifier) || handled.current === request.identifier) return;
    handled.current = request.identifier;
    const route = readAlertTokenLink(request.content?.data?.url);
    if (route) router.push(route);
    Notifications.clearLastNotificationResponse();
  }, [navigationReady, response, router]);

  return null;
}

function AlertBanner() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c, space, radius } = useTokens();
  const notice = useAlertBanner((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => useAlertBanner.setState({ notice: null }), BANNER_DURATION_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const dismiss = () => useAlertBanner.setState({ notice: null });
  const { token, priceUsd, asOf } = notice.payload;
  return (
    <View style={{ position: "absolute", top: insets.top + space[2], left: space[3], right: space[3], zIndex: 10,
      elevation: 5, backgroundColor: c.surface, borderColor: c.brand, borderWidth: 1, borderRadius: radius.lg, padding: space[3], gap: space[1] }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2] }}>
        <Pressable accessibilityRole="link" accessibilityHint="Open token details" style={{ flex: 1 }} onPress={() => {
          router.push(alertTokenRoute(token, notice.roomId));
          dismiss();
        }}>
          <Txt variant="label" color={c.brand} accessibilityLiveRegion="polite">Room alert</Txt>
          <Txt variant="callout">{alertConditionText(notice.payload)}</Txt>
          <Txt variant="mono" muted>{`${token.slice(0, 6)}…${token.slice(-4)} · ${formatPriceUsd(priceUsd)}`}</Txt>
          <Txt variant="caption" muted>{`As of ${formatMarketTime(asOf)}`}</Txt>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss price alert" onPress={dismiss}
          style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="close" size={24} color={c.textMuted} />
        </Pressable>
      </View>
      <PoweredByCoingecko />
    </View>
  );
}

export function AlertDeliveryHost() {
  const hasRooms = useBond((s) => s.rooms.length > 0);
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);

  useEffect(() => {
    if (!hasRooms || !did || !secretKey) return;
    const refresh = () => {
      if (AppState.currentState === "active") void pollAlertInbox({ did, secretKey }).catch(() => {});
    };
    const onOpen = () => {
      refresh();
      if (hasPhoneNotifications) {
        void getAlertNotificationAccess().then((access) => {
          if (access === "enabled") return registerAlertInbox();
        }).catch(() => {});
      }
    };
    onOpen();
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") onOpen(); });
    const timer = setInterval(refresh, INBOX_REFRESH_MS);
    return () => { subscription.remove(); clearInterval(timer); };
  }, [did, hasRooms, secretKey]);

  return <><AlertBanner />{hasPhoneNotifications ? <NotificationRoute /> : null}</>;
}
