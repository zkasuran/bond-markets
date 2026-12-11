import { useEffect, useState } from "react";
import { AppState, ScrollView, View } from "react-native";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { parseScan, type ScanResult } from "@/scan/parse";
import { ScanAddress, tokenSafetyRoute } from "@/scan/ScanAddress";
import { ScanCamera } from "@/scan/ScanCamera";
import { ScanPayment } from "@/scan/ScanPayment";
import { useTokens } from "@/theme";

export default function ScanScreen() {
  const router = useRouter();
  const focused = useIsFocused();
  const { roomId } = useLocalSearchParams<{ roomId?: string }>();
  const { c, space } = useTokens();
  const [active, setActive] = useState(AppState.currentState === "active");
  const [result, setResult] = useState<ScanResult | "invalid" | null>(null);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setActive(state === "active"));
    setActive(AppState.currentState === "active");
    return () => sub.remove();
  }, []);

  const onCode = (data: string) => {
    const scan = parseScan(data);
    setResult(scan ?? "invalid");
    if (scan?.kind === "mint") router.replace(tokenSafetyRoute(scan.address));
    if (scan?.kind === "invite") router.replace({ pathname: `/join/${scan.room}`, params: { t: scan.token } });
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space[4], gap: space[5] }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <View>
            <Txt variant="label" color={c.brand}>Bond Markets</Txt>
            <Txt variant="display">Scan a QR code</Txt>
          </View>
          <Button title="Close" variant="ghost" onPress={() => router.canGoBack() ? router.back() : router.replace("/")} />
        </View>
        <Txt muted>Scan a token, wallet, payment request or room invite.</Txt>
        {!result && focused && active ? <ScanCamera onCode={onCode} /> : null}
        {result === "invalid" ? <Txt accessibilityLiveRegion="polite">That code wasn’t recognized. Check the address or ask for a new QR code.</Txt> : null}
        {result && result !== "invalid" && (result.kind === "address" || result.kind === "pool") && focused && active ? (
          <ScanAddress kind={result.kind} address={result.address} />
        ) : null}
        {result && result !== "invalid" && result.kind === "pay" ? <ScanPayment request={result} roomId={roomId} /> : null}
        {result ? <Button title="Scan again" variant="secondary" onPress={() => setResult(null)} /> : null}
      </ScrollView>
    </Screen>
  );
}
