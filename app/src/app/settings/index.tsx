import { Linking, ScrollView, View } from "react-native";
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { CallNetworkSettings } from "@/calls/CallNetworkSettings";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { useProtection } from "@/protection/LockGate";
import { AlertNotificationSettings } from "@/settings/AlertNotificationSettings";
import { FiatCurrencySettings } from "@/settings/FiatCurrencySettings";
import { WalletBindingSettings } from "@/settings/WalletBindingSettings";
import { useTokens } from "@/theme";

const COINGECKO_API_TERMS = "https://www.coingecko.com/en/api_terms";
const lockLabel = { none: "Off", pin: "PIN", biometric: "Biometric" } as const;

export default function SettingsScreen() {
  const router = useRouter();
  const { c, space } = useTokens();
  const lock = useProtection((s) => s.policy.methods.openApp);
  const lockReady = useProtection((s) => s.ready);
  const config = Constants.expoConfig;
  const commit = config?.extra?.buildCommit;

  return (
    <Screen>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[3] }}>
        <Button title="Back" variant="ghost" onPress={() => router.canGoBack() ? router.back() : router.replace("/you")} />
        <Txt variant="heading" accessibilityRole="header">Settings</Txt>
      </View>
      <ScrollView contentContainerStyle={{ padding: space[4], paddingBottom: space[7], gap: space[4] }}>
        <CallNetworkSettings />
        <FiatCurrencySettings />
        <AlertNotificationSettings />
        <Card style={{ gap: space[3] }}>
          <Txt variant="heading">App lock</Txt>
          <Txt variant="body" muted>{lockReady ? `Unlock method: ${lockLabel[lock]}` : "Loading unlock method…"}</Txt>
          <Button title="Manage app lock" variant="secondary" onPress={() => router.push("/protection")} />
        </Card>
        <WalletBindingSettings />
        <Card style={{ gap: space[3] }}>
          <Txt variant="heading">Data and privacy</Txt>
          <Txt variant="body" muted>Room members can see your display name, public identity and what you post. Agents you ask can read the thread context.</Txt>
          <Txt variant="body" muted>Payment receipts show the public wallet addresses, amounts and transaction signatures. A shared PnL card shows your bound public wallet and its PnL. Solana transactions are public.</Txt>
          <Txt variant="body" muted>Your PIN and private signing key stay on this device. Your notification and currency settings stay here too.</Txt>
        </Card>
        <Card style={{ gap: space[3] }}>
          <Txt variant="heading">Market data</Txt>
          <PoweredByCoingecko />
          <Txt variant="body" muted>Prices and rates come from Coingecko. Shared receipts keep the quote shown when you post.</Txt>
          <Txt variant="callout" color={c.brand} accessibilityRole="link" style={{ textDecorationLine: "underline" }}
            onPress={() => void Linking.openURL(COINGECKO_API_TERMS).catch(() => {})}>Coingecko API terms</Txt>
        </Card>
        <Card style={{ gap: space[2] }}>
          <Txt variant="heading">About Bond Markets</Txt>
          <Txt variant="body" muted>Version {config?.version ?? "unavailable"}</Txt>
          <Txt variant="label" faint>Build commit</Txt>
          <Txt variant="mono" selectable>{typeof commit === "string" ? commit : "Unavailable"}</Txt>
        </Card>
      </ScrollView>
    </Screen>
  );
}
