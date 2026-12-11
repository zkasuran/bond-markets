import { useState } from "react";
import { Pressable } from "react-native";
import { useRouter } from "expo-router";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { tokenSafetyRoute } from "@/market/safety/route";
import { SafetyReasons, SafetyVerdict } from "@/market/safety/SafetyFindings";
import type { SafetyCardPayload } from "@/model/safety-card";
import { touchTarget, useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

export function SafetyCard({ payload }: { payload: SafetyCardPayload }) {
  const { c, space } = useTokens();
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const { address, symbol, snapshotAt, stale, verdict, reasons } = payload;

  return (
    <Card style={{ gap: space[2], padding: space[3] }}>
      <Txt variant="label" muted accessibilityRole="header">Shared safety check</Txt>
      <Txt variant="callout">{symbol ?? "Solana token"} · {shortMiddle(address)}</Txt>
      <SafetyVerdict level={verdict} />
      <Txt variant="caption" muted>{stale ? "Cached check from" : "Checked at"} {new Date(snapshotAt).toLocaleString()}</Txt>
      <SafetyReasons reasons={expanded ? reasons : reasons.slice(0, 1)} />
      {reasons.length > 1 ? (
        <Pressable testID="safety-card-toggle-reasons" accessibilityRole="button" accessibilityState={{ expanded }}
          style={{ ...touchTarget, justifyContent: "center" }} onPress={() => setExpanded((open) => !open)}>
          <Txt variant="caption" color={c.brand}>{expanded ? "Show fewer checks" : "Show all checks"}</Txt>
        </Pressable>
      ) : null}
      <Txt variant="caption" color={c.brand} accessibilityRole="link" onPress={() => router.push(tokenSafetyRoute(address))}>
        Open current safety check
      </Txt>
      <PoweredByCoingecko />
    </Card>
  );
}
