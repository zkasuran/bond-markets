import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { FlatList, Switch, View } from "react-native";
import { bondGatewayBaseUrl } from "@/bridge/net";
import type { SessionSigner } from "@/bridge/session";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { verifyNode } from "@/identity/sign";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { TokenSkeleton } from "@/market/token-detail/TokenDataBlock";
import { isType } from "@/model/messages";
import type { Membership } from "@/rooms/roles";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { CallerRow } from "./CallerRow";
import { loadRoomCalls } from "./history";
import { canonicalCall } from "./payload";

const EMPTY: never[] = [];

export function RoomLeaderboard({ roomId, signer }: { roomId: string; signer: SessionSigner }) {
  const { c, space } = useTokens();
  const gateway = bondGatewayBaseUrl();
  const members = useBond((s) => s.members[roomId]) ?? EMPTY;
  const nodes = useBond((s) => s.nodes[roomId]) ?? EMPTY;
  const [seekersOnly, setSeekersOnly] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["room-calls", gateway, signer.did, roomId],
    queryFn: ({ signal }) => loadRoomCalls(roomId, signer, signal, gateway),
    retry: false,
  });
  const callers = query.data ?? EMPTY;
  const { people, symbols } = useMemo(() => {
    const people = new Map<string, Pick<Membership, "did" | "displayName" | "kind" | "handle">>(members.map((m) => [m.did, m]));
    const symbols = new Map<string, string>();
    const receipts = new Map(callers.flatMap((caller) => caller.history.map((r) => [r.signature, r] as const)));
    // A remote member's signed call may arrive before their room profile. Match the receipt before using its labels.
    for (const node of nodes) {
      if (node.roomId !== roomId || !isType(node, "call")) continue;
      const anchor = node.payload;
      const row = receipts.get(anchor.signature);
      if (!row || row.cluster !== anchor.cluster || node.author?.did !== row.call.did ||
          canonicalCall(anchor.call) !== canonicalCall(row.call) || verifyNode(node) !== "verified") continue;
      if (!people.has(row.call.did)) people.set(row.call.did, node.author);
      if (anchor.symbol) symbols.set(row.signature, anchor.symbol);
    }
    return { people, symbols };
  }, [members, nodes, callers, roomId]);

  const rows = seekersOnly ? callers.filter((r) => r.sgtMint !== null) : callers;
  const refresh = () => { void query.refetch({ cancelRefetch: false }); };
  return (
    <FlatList
      data={rows} keyExtractor={(r) => r.key}
      refreshing={query.isRefetching} onRefresh={refresh}
      contentContainerStyle={{ padding: space[4], gap: space[3], paddingBottom: space[8] }}
      ListHeaderComponent={<View style={{ gap: space[2] }}>
        <Txt variant="title" accessibilityRole="header">Leaderboard</Txt>
        <Txt variant="caption" muted>Ranked by average return on resolved calls. Tap a caller for their receipts.</Txt>
        <PoweredByCoingecko />
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 }}>
          <Txt variant="callout">Seekers only</Txt>
          <Switch accessibilityLabel="Seekers only" style={{ minHeight: 44 }} value={seekersOnly} onValueChange={setSeekersOnly}
            trackColor={{ true: c.brand, false: c.borderStrong }} />
        </View>
        {query.isError ? <View style={{ gap: space[2] }}>
          <Txt variant="callout" color={c.warning} accessibilityRole="alert">
            {query.data ? "Showing the last update. Check your connection and retry." : "Could not load calls. Check your connection and retry."}
          </Txt>
          <Button title="Retry" variant="secondary" onPress={refresh} loading={query.isFetching} />
        </View> : null}
      </View>}
      ListEmptyComponent={query.isPending ? <TokenSkeleton label="Loading room calls" height={108} /> : query.data ? (
        <Txt variant="body" muted>{seekersOnly ? "No attested Seeker calls in this room yet." : "No verified calls yet. Open a token in the room and tap Call it."}</Txt>
      ) : undefined}
      renderItem={({ item }) => <CallerRow caller={item} member={people.get(item.did)} symbols={symbols}
        expanded={expanded === item.key} toggle={() => setExpanded((current) => current === item.key ? null : item.key)} />}
    />
  );
}
