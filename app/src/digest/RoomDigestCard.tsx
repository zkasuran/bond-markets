import type { PropsWithChildren } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { alertConditionText } from "@/alerts/description";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { formatCompactUsd, formatPriceUsd } from "@/market/format";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { PercentChange } from "@/market/PriceFigures";
import type { DigestCall, RoomDigestPayload } from "@/model/room-digest";
import { useTokens } from "@/theme";
import { ellipsify } from "@/utils/ellipsify";

function Section({ title, children }: PropsWithChildren<{ title: string }>) {
  const { c, space } = useTokens();
  return (
    <Card sunken style={{ padding: space[3], gap: space[1] }}>
      <Txt variant="label" color={c.agent} accessibilityRole="header">{title}</Txt>
      {children}
    </Card>
  );
}

function TokenLink({ address, room, label, children }: PropsWithChildren<{ address: string; room: string; label: string }>) {
  const router = useRouter();
  const { c, space } = useTokens();
  return (
    <Pressable accessibilityRole="link" accessibilityHint="Open token details" style={{ minHeight: 44, paddingVertical: space[1], justifyContent: "center" }}
      onPress={() => router.push({ pathname: "/token/[address]", params: { address, room } })}>
      <Txt variant="callout" color={c.verified} numberOfLines={2}>{label}</Txt>
      {children}
    </Pressable>
  );
}

export function RoomDigestCard({ payload, roomId }: { payload: RoomDigestPayload; roomId: string }) {
  const { space } = useTokens();
  const { watch, calls, alerts, trending } = payload;
  const mintLabel = (address: string) => watch.tokens.find((row) => row.address === address)?.symbol ?? ellipsify(address, 6);
  const callLabel = ({ token, direction, horizon }: DigestCall) => `${mintLabel(token)} ${direction === "up" ? "Up" : "Down"} · ${horizon}`;
  return (
    <View style={{ gap: space[2] }}>
      <Txt variant="heading" accessibilityRole="header">Morning digest</Txt>
      <Txt variant="caption" muted>{payload.day} · {payload.timeZone}</Txt>
      <Section title="Watchlist · 24h moves">
        {watch.total > watch.tokens.length ? <Txt variant="caption" muted>{`Showing ${watch.tokens.length} of ${watch.total} watched tokens`}</Txt> : null}
        {watch.tokens.map((token) => (
          <TokenLink key={token.address} address={token.address} room={roomId} label={mintLabel(token.address)}>
            <Txt variant="mono" muted>{token.priceUsd === null ? "Price unavailable" : formatPriceUsd(token.priceUsd)}</Txt>
            {token.change24hPct !== null ? <PercentChange label="24h" value={token.change24hPct} /> : null}
          </TokenLink>
        ))}
        {!watch.total ? <Txt variant="caption" muted>Add a token to the room watchlist to see its move here.</Txt> : null}
      </Section>
      <Section title="Calls">
        <Txt variant="caption" muted>{`Opened: ${calls.openedCount} · Resolved: ${calls.resolvedCount}`}</Txt>
        {calls.opened.map((call) => (
          <TokenLink key={`open:${call.signature}`} address={call.token} room={roomId} label={`Opened · ${callLabel(call)}`}>
            <Txt variant="caption" muted>{ellipsify(call.caller, 5)} · Entry {formatPriceUsd(call.entryPriceUsd)}</Txt>
          </TokenLink>
        ))}
        {calls.resolved.map((call) => (
          <TokenLink key={`resolved:${call.signature}`} address={call.token} room={roomId} label={`Resolved · ${callLabel(call)}`}>
            <Txt variant="caption" muted>{ellipsify(call.caller, 5)} · Close {formatPriceUsd(call.exitPriceUsd)}</Txt>
            <PercentChange label="Return" value={call.returnPct} />
          </TokenLink>
        ))}
        {calls.pendingCount > 0 ? <Txt variant="caption" muted>{`Waiting for a closing price: ${calls.pendingCount}`}</Txt> : null}
      </Section>
      <Section title="Alerts">
        <Txt variant="caption" muted>{`Fired: ${alerts.count}`}</Txt>
        {alerts.fired.map(({ id, payload: alert }) => (
          <TokenLink key={id} address={alert.token} room={roomId} label={mintLabel(alert.token)}>
            <Txt variant="caption" muted>{alertConditionText(alert)}</Txt>
          </TokenLink>
        ))}
      </Section>
      <Section title="Top trending Solana pool">
        {trending ? (
          <TokenLink address={trending.token} room={roomId} label={trending.name ?? trending.symbol ?? ellipsify(trending.pool, 6)}>
            {trending.liquidityUsd !== null ? <Txt variant="caption" muted>{`Liquidity ${formatCompactUsd(trending.liquidityUsd)}`}</Txt> : null}
            {trending.change24hPct !== null ? <PercentChange label="24h" value={trending.change24hPct} /> : null}
          </TokenLink>
        ) : <Txt variant="caption" muted>Trending pool unavailable</Txt>}
      </Section>
      <PoweredByCoingecko />
    </View>
  );
}
