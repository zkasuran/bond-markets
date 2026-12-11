import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, Switch, View } from "react-native";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { digestWatchEdits } from "@/market/room-watchlist";
import { useBond, type Room } from "@/state/store";
import { useTokens } from "@/theme";
import type { SessionSigner } from "@/bridge/session";
import { createRoomDigestClient } from "./client";

export function RoomDigestSetting({ room }: { room: Room }) {
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const owner = useBond((s) => s.members[room.id]?.some((member) => member.did === did && member.role === "owner"));
  if (!owner || !did || !secretKey) return null;
  return <DigestToggle key={`${room.id}:${did}`} room={room} signer={{ did, secretKey }} />;
}

function DigestToggle({ room, signer }: { room: Room; signer: SessionSigner }) {
  const { c, space } = useTokens();
  const client = createRoomDigestClient(signer);
  const cache = useQueryClient();
  const key = ["room-digest", client.baseUrl, room.id, signer.did];
  const setting = useQuery({ queryKey: key, queryFn: ({ signal }) => client.get(room.id, signal), retry: false });
  const change = useMutation({
    mutationFn: (enabled: boolean) => client.set(room, enabled, enabled ? digestWatchEdits(room.id, useBond.getState().nodes[room.id] ?? []) : []),
    onSuccess: async (preference) => {
      await cache.cancelQueries({ queryKey: key, exact: true });
      cache.setQueryData(key, preference);
    },
  });
  return (
    <Card sunken style={{ gap: space[2] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }}>
        <View style={{ flex: 1, gap: space[1] }}>
          <Txt variant="callout">Daily digest</Txt>
          <Txt variant="caption" muted>
            {setting.data?.enabled ? `Scout posts at 8:00 AM (${setting.data.timeZone}).` : "Scout posts a recap at 8:00 AM in your phone’s time zone."}
          </Txt>
        </View>
        <Switch accessibilityLabel="Daily digest" style={{ minHeight: 44 }} value={setting.data?.enabled ?? false}
          disabled={!setting.data || change.isPending} trackColor={{ true: c.brand }}
          onValueChange={(enabled) => { if (setting.data && !change.isPending) change.mutate(enabled); }} />
      </View>
      {setting.isPending ? <Txt variant="caption" muted>Loading digest setting…</Txt> : null}
      {setting.isError ? (
        <Pressable onPress={() => { void setting.refetch(); }} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center" }}>
          <Txt variant="caption" color={c.tampered}>Could not load the digest setting. Tap to retry.</Txt>
        </Pressable>
      ) : null}
      {change.isError ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{change.error.message}</Txt> : null}
    </Card>
  );
}
