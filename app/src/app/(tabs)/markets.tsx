import { useRouter } from "expo-router";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { ScanButton } from "@/scan/ScanButton";
import { useTokens } from "@/theme";

export default function MarketsTab() {
  const router = useRouter();
  const { space } = useTokens();
  return (
    <Screen padded style={{ gap: space[4] }}>
      <Txt variant="display">Market</Txt>
      <Card glow="brand" style={{ gap: space[3] }}>
        <Txt variant="heading">Check a token before you share it</Txt>
        <Txt muted>Scan a token for its safety report or a wallet to see its PnL.</Txt>
        <ScanButton />
      </Card>
      <Button title="Browse the Skills Market" variant="secondary" onPress={() => router.push("/market")} />
    </Screen>
  );
}
