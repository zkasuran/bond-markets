import { skipToken, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { bondGatewayBaseUrl } from "../bridge/net";
import { Button } from "../components/ui/Button";
import { Txt } from "../components/ui/Text";
import type { CallPayload } from "../model/call";
import type { Identity } from "../model/node";
import { useBond } from "../state/store";
import { useTokens } from "../theme";
import { verifySeekerAttestation } from "./attestation";
import { createSeekerClient } from "./client";
import { SeekerBadge } from "./SeekerBadge";
import { useSeekerKey } from "./use-seeker-key";

/** Show this caller's real room leaderboard row from the signed call receipt. */
export function SeekerStanding({ call, author }: { call: CallPayload; author: Identity }) {
  const { c, space } = useTokens();
  const [open, setOpen] = useState(false);
  const gateway = bondGatewayBaseUrl();
  const viewer = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const issuer = useSeekerKey(!!author.seekerAttestation);
  const proof = useMemo(() => issuer && author.kind === "human" && author.did === call.did &&
    verifySeekerAttestation(author.seekerAttestation, issuer, call.did, call.caller) ? author.seekerAttestation : null,
  [author, call.did, call.caller, issuer]);
  const row = useQuery({
    queryKey: ["seeker-standing", gateway, viewer, call.room, proof?.sig], enabled: open && !!(proof && viewer && secretKey),
    queryFn: viewer && secretKey && proof ? () => createSeekerClient({ did: viewer, secretKey }, gateway).standing(call.room, proof) : skipToken,
    retry: false, staleTime: 30_000,
  });
  if (!proof || !viewer || !secretKey) return null;
  if (!open) return <Button title="View room rank" variant="ghost" onPress={() => setOpen(true)} />;
  return <View style={{ gap: space[1] }}>
    <Txt variant="label" muted>Room leaderboard</Txt>
    {row.isError ? <Button title="Retry room rank" variant="ghost" onPress={() => void row.refetch()} /> : row.isPending ? (
      <View accessibilityLabel="Loading room rank" accessibilityState={{ busy: true }} style={{ width: "60%", height: 22, backgroundColor: c.surfaceSunken }} />
    ) : row.data ? (
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[2] }}>
        <Txt variant="callout" style={{ fontVariant: ["tabular-nums"], flexShrink: 1 }}>{`#${row.data.rank} ${author.displayName}`}</Txt>
        <SeekerBadge />
        <Txt variant="caption" muted>{`${row.data.calls} ${row.data.calls === 1 ? "call" : "calls"}`}</Txt>
      </View>
    ) : <Txt variant="caption" muted>No Seeker rank for this caller yet.</Txt>}
  </View>;
}
