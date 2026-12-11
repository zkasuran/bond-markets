import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PressableScale } from "@/components/motion/PressableScale";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { MarketSearch } from "@/market/MarketSearch";
import { marketTokenLabel, type MarketRowToken } from "@/market/MarketTokenRow";
import { MAX_PERSONAL_WATCHES } from "@/market/personal-watchlist";
import { watchSymbol } from "@/model/watch";
import { WSOL_MINT } from "@/solana/config";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { ellipsify } from "@/utils/ellipsify";
import { StepPanel, type StepActionProps } from "./StepPanel";

const POPULAR: MarketRowToken[] = [
  { address: WSOL_MINT, symbol: "SOL" },
  { address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP" },
  { address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK" },
];

export function WatchStep({ onFinish, hasInvite, busy, error, run }: StepActionProps & {
  onFinish: () => void;
  hasInvite: boolean;
}) {
  const { c, radius, space } = useTokens();
  const watched = useBond((s) => s.personalWatchlist);

  function renderChoice(token: MarketRowToken, key: string, compact = false) {
    const label = marketTokenLabel(token);
    const checked = watched.some(({ address }) => address === token.address);
    return (
      <PressableScale
        key={key} disabled={busy} accessibilityRole="checkbox" accessibilityLabel={`Watch ${label}`}
        accessibilityState={{ checked, disabled: busy }}
        onPress={() => run(async () => {
          const { setPersonalWatch } = useBond.getState();
          if (checked) await setPersonalWatch({ action: "remove", address: token.address });
          else if (watched.length >= MAX_PERSONAL_WATCHES) return "Remove a token before adding another to your watchlist.";
          else await setPersonalWatch({ action: "add", address: token.address, symbol: watchSymbol(token.symbol) });
        }, "Could not save that token. Try again.")}
        style={{
          minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2], padding: space[3],
          borderRadius: compact ? radius.pill : radius.md, borderWidth: 1, borderColor: checked ? c.brand : c.border,
          backgroundColor: checked ? c.brandSoft : c.surface,
        }}>
        <Ionicons name={checked ? "checkmark-circle" : "add-circle-outline"} size={19} color={checked ? c.brand : c.textMuted} />
        <View style={compact ? undefined : { flex: 1, minWidth: 0 }}>
          <Txt variant="callout" numberOfLines={1}>{label}</Txt>
          {compact ? null : <Txt variant="caption" muted numberOfLines={1}>{ellipsify(token.address, 8)}</Txt>}
        </View>
      </PressableScale>
    );
  }

  return (
    <StepPanel
      title="Pick tokens to watch"
      intro="Add tokens to your personal watchlist. You'll find their prices in the Market tab."
      error={error}
      actions={<Button title={hasInvite ? "Continue to invite" : "Open market chat"} loading={busy} onPress={onFinish} />}
    >
      <View style={{ gap: space[2] }}>
        <Txt variant="heading">Popular on Solana</Txt>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
          {POPULAR.map((token) => renderChoice(token, token.address, true))}
        </View>
        <Txt variant="caption" muted accessibilityLiveRegion="polite">{`${watched.length} on your watchlist`}</Txt>
      </View>
      <MarketSearch renderRow={renderChoice} />
    </StepPanel>
  );
}
