import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useMarketSafety } from "@/market/hooks";
import { AddressReport } from "@/scan/AddressReport";
import { useTokens } from "@/theme";

export function tokenSafetyRoute(address: string) {
  return { pathname: "/token/[address]", params: { address, section: "safety" } } as const;
}

export function TokenSafety({ address }: { address: string | null }) {
  const router = useRouter();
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
      {address ? <Button title="View token details" variant="secondary" onPress={() => router.setParams({ section: "details" })} /> : null}
    </AddressReport>
  );
}
