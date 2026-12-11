import { useLocalSearchParams } from "expo-router";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useMarketSafety } from "@/market/hooks";
import { isSolanaAddress } from "@/market/reference";
import { AddressReport } from "@/scan/AddressReport";
import { useTokens } from "@/theme";

export default function TokenSafety() {
  const params = useLocalSearchParams<{ address: string }>();
  const address = isSolanaAddress(params.address) ? params.address : null;
  const query = useMarketSafety(address);
  const { c, space } = useTokens();
  const report = query.data;
  const colors = { ok: c.verified, caution: c.warning, danger: c.tampered, unknown: c.textMuted };
  return (
    <AddressReport title="Token safety" address={address} query={query}>
      {report ? (
        <Card style={{ gap: space[3] }}>
          <Txt variant="label">{report.symbol ?? "Token"}</Txt>
          <Txt variant="title" color={colors[report.verdict]}>{report.verdict.toUpperCase()}</Txt>
          {report.reasons.map((reason) => <Txt key={reason.code}>{reason.text}</Txt>)}
        </Card>
      ) : null}
    </AddressReport>
  );
}
