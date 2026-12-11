import "@/global.css";

import { useEffect } from "react";
import { ScrollView, View } from "react-native";
import { Stack, useGlobalSearchParams, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useFonts } from "expo-font";

import { useBond } from "@/state/store";
import { families, useTokens } from "@/theme";
import { LockGate } from "@/protection/LockGate";
import { Txt } from "@/components/ui/Text";
import { Button } from "@/components/ui/Button";
import { useWallet } from "@/solana/store";
import { AppProviders } from "@/components/app-providers";
import { useQueryClient } from "@tanstack/react-query";
import { inviteParams } from "@/rooms/invite-links";
import { AlertDeliveryHost } from "@/alerts/AlertDeliveryHost";
import { observeWatchlistWidgets } from "@/widget/register";
import { useReduceMotion } from "@/components/motion/MotionPreferences";

void SplashScreen.preventAutoHideAsync();

// Expo Router renders a named `ErrorBoundary` export from a route in place of that route's
// subtree when it throws, so one bad screen shows a recoverable error instead of blanking
// the whole app (Hardened to ship, point 10). Kept self-contained: a plain themed view with
// a retry, so the fallback itself cannot depend on the thing that just failed.
export function ErrorBoundary({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  const { c, space, radius } = useTokens();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: space[6], gap: space[4] }}
      >
        <View
          style={{
            width: 72,
            height: 72,
            borderRadius: radius.pill,
            backgroundColor: c.tamperedSoft,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ionicons name="warning-outline" size={34} color={c.tampered} />
        </View>
        <Txt variant="title" style={{ textAlign: "center" }}>This screen hit an error</Txt>
        <Txt variant="body" muted style={{ textAlign: "center" }}>
          The rest of Bond is fine. Try again or go back.
        </Txt>
        <Txt variant="mono" faint selectable style={{ textAlign: "center" }}>
          {String(error?.message ?? error)}
        </Txt>
        <Button title="Try again" variant="primary" onPress={() => void retry()} />
      </ScrollView>
    </View>
  );
}

export default function RootLayout() {
  return <AppProviders><BondNavigator /></AppProviders>;
}

function BondNavigator() {
  const { c, scheme } = useTokens();
  const reduced = useReduceMotion();
  const slide = reduced ? "none" : "slide_from_right";
  const sheet = reduced ? "none" : "slide_from_bottom";
  const ready = useBond((s) => s.ready);
  const onboarded = useBond((s) => s.onboarded);
  const init = useBond((s) => s.init);
  const router = useRouter();
  const queries = useQueryClient();
  const [section] = useSegments();
  const { room, t } = useGlobalSearchParams();
  // Geist, one family per weight (see theme). A font error never blocks the app: text
  // falls back to the system face and the splash still lifts.
  const [fontsLoaded, fontError] = useFonts({
    [families.regular]: require("../../assets/fonts/Geist-Regular.ttf"),
    [families.medium]: require("../../assets/fonts/Geist-Medium.ttf"),
    [families.semibold]: require("../../assets/fonts/Geist-SemiBold.ttf"),
    [families.bold]: require("../../assets/fonts/Geist-Bold.ttf"),
    [families.black]: require("../../assets/fonts/Geist-Black.ttf"),
    [families.mono]: require("../../assets/fonts/GeistMono-Regular.ttf"),
    [families.monoMedium]: require("../../assets/fonts/GeistMono-Medium.ttf"),
  });
  const fontsSettled = fontsLoaded || !!fontError;

  useEffect(() => observeWatchlistWidgets(useBond, queries), [queries]);

  useEffect(() => {
    void init();
    void useWallet.getState().restoreSession();
  }, [init]);

  useEffect(() => {
    if (ready && fontsSettled) void SplashScreen.hideAsync().catch(() => {});
  }, [ready, fontsSettled]);

  useEffect(() => {
    if (!ready || onboarded || section === "onboarding") return;
    const invite = section === "join" ? inviteParams(room, t) : null;
    router.replace(invite ? { pathname: "/onboarding", params: { room: invite.roomId, t: invite.token } } : "/onboarding");
  }, [ready, onboarded, section, room, t, router]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style={scheme === "dark" ? "light" : "dark"} />
        <View style={{ flex: 1, backgroundColor: c.bg }}>
          <LockGate>
            <Stack
              screenOptions={{
                headerShown: false,
                animation: reduced ? "none" : "default",
                contentStyle: { backgroundColor: c.bg },
              }}
            >
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="onboarding" options={{ animation: reduced ? "none" : "fade" }} />
              <Stack.Screen name="room/[roomId]/index" options={{ animation: slide }} />
              <Stack.Screen name="room/[roomId]/settings" options={{ animation: slide }} />
              <Stack.Screen name="bridge/connect" options={{ presentation: "modal", animation: sheet }} />
              <Stack.Screen name="wallet/index" options={{ presentation: "modal", animation: sheet }} />
              <Stack.Screen name="settings/index" options={{ animation: slide }} />
              <Stack.Screen name="protection/index" options={{ presentation: "modal", animation: sheet }} />
              <Stack.Screen name="market/index" options={{ animation: slide }} />
              <Stack.Screen name="market/[id]" options={{ animation: slide }} />
            </Stack>
            {ready && onboarded ? <AlertDeliveryHost /> : null}
          </LockGate>
        </View>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
