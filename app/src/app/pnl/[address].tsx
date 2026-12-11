import { useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { formatPriceUsd } from "@/market/format";
import { useMarketWalletPnl } from "@/market/hooks";
import { PnlMovers } from "@/market/pnl/PnlFigures";
import { isSolanaAddress } from "@/market/reference";
import { AddressReport } from "@/scan/AddressReport";
import { tokenSafetyRoute } from "@/market/safety/route";
import { useTokens } from "@/theme";

export default function WalletPnl() {
  const router = useRouter();
  const params = useLocalSearchParams<{ address: string }>();
  const address = isSolanaAddress(params.address) ? params.address : null;
  const query = useMarketWalletPnl(address);
  const { c, space } = useTokens();
  const report = query.data;
  return (
    <AddressReport title="Wallet PnL" address={address} query={query}>
      {report ? (
        <Card style={{ gap: space[2] }}>
          {[["Realized", report.totalRealizedPnlUsd], ["Unrealized", report.totalUnrealizedPnlUsd]].map(([label, value]) => (
            <Txt key={label} variant="callout" color={value.startsWith("-") ? c.tampered : c.verified} style={{ fontVariant: ["tabular-nums"] }}>
              {label}: {value.startsWith("-") ? "" : "+"}{formatPriceUsd(value)}
            </Txt>
          ))}
          <PnlMovers data={report} />
        </Card>
      ) : null}
      {address ? <Button title="Check this address as a token" variant="secondary" onPress={() => router.replace(tokenSafetyRoute(address))} /> : null}
      <Button title="Look up another wallet" variant="ghost" onPress={() => router.push("/pnl")} />
    </AddressReport>
  );
}
