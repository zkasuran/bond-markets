import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useMarketSafety } from "@/market/hooks";
import { SafetyReasons, SafetyVerdict } from "@/market/safety/SafetyFindings";
import { SafetyNumbers } from "@/market/safety/SafetyNumbers";
import { SafetyRoomActions } from "@/market/safety/SafetyRoomActions";
import { AddressReport } from "@/scan/AddressReport";
import { useTokens } from "@/theme";

export function TokenSafety({ address, roomId }: { address: string | null; roomId?: string }) {
  const router = useRouter();
  const query = useMarketSafety(address);
  const { c, space } = useTokens();
  const report = query.data?.address === address ? query.data : undefined;
  const data = report && query.error ? { ...report, stale: true } : report;
  return (
    <AddressReport title="Token safety" address={address} refreshTitle="Refresh safety check"
      query={{ data, error: query.error, refetch: query.refetch, isFetching: query.isFetching }}>
      {data ? (
        <>
          <Card style={{ gap: space[2] }}>
            <Txt variant="label">{data.symbol ?? "Solana token"}</Txt>
            <SafetyVerdict level={data.verdict} />
            {data.stale ? <Txt variant="caption" color={c.warning}>Showing a saved check.</Txt> : null}
          </Card>
          <SafetyRoomActions key={data.address} report={data} sourceRoomId={roomId} />
          <Card style={{ gap: space[3] }}>
            <Txt variant="heading" accessibilityRole="header">What we checked</Txt>
            <SafetyReasons reasons={data.reasons} />
          </Card>
          <SafetyNumbers facts={data.facts} />
        </>
      ) : null}
      {address ? <Button title="View token details" variant="secondary" onPress={() => router.setParams({ section: "details" })} /> : null}
    </AddressReport>
  );
}
