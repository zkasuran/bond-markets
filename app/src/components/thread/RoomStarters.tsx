import { useRef, useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { BondMark } from "@/components/motion/BondMark";
import { PressableScale } from "@/components/motion/PressableScale";
import { Txt } from "@/components/ui/Text";
import { isSolanaAddress } from "@/market/reference";
import { PNL_PROMPT, roomStarters } from "@/rooms/market-room";
import type { Membership } from "@/rooms/roles";
import { useTokens } from "@/theme";
import { enter } from "@/theme/motion";
import { shortMiddle } from "./receipt";

export function RoomStarters({ agents, marketSetup, walletAddress, onSend }: {
  agents: Membership[];
  marketSetup: boolean;
  walletAddress: string | null;
  onSend: (body: string, mentions: string[]) => Promise<void>;
}) {
  const { c, radius, space } = useTokens();
  const { agent, market, prompts } = roomStarters(agents, marketSetup);
  const introduceScout = marketSetup && market;
  let description = agent ? `Tap the @${agent.displayName} chip below, then send a message.` : "Send the first message.";
  if (market) {
    description = introduceScout ? "Ask Scout about a Solana price, token safety or what's trending. The reply includes its data source."
      : "Ask @scout about a Solana token or wallet. Its answer stays in the thread with the market data.";
  }
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function send(prompt: string) {
    if (!agent || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    try {
      await onSend(prompt, [agent.did]);
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space[5], gap: space[4] }}>
      <Animated.View entering={enter.fade(80)} style={{ height: 76, justifyContent: "center" }}>
        <BondMark size={38} animate rings breathe delay={200} />
      </Animated.View>
      <Animated.View entering={enter.hero(2)} style={{ alignItems: "center", gap: space[2] }}>
        <Txt variant="title" style={{ textAlign: "center" }}>
          {introduceScout ? "Meet @scout" : `Say hi to ${agent?.displayName ?? "the room"}`}
        </Txt>
        <Txt variant="body" muted style={{ textAlign: "center", maxWidth: 300 }}>{description}</Txt>
      </Animated.View>
      {agent ? (
        <View style={{ gap: space[2], alignSelf: "stretch", marginTop: space[2] }}>
          {prompts.map((prompt, i) => {
            const wallet = prompt === PNL_PROMPT && isSolanaAddress(walletAddress) ? walletAddress : null;
            return (
              <Animated.View key={prompt} entering={enter.row(i + 3)}>
                <PressableScale
                  onPress={() => send(wallet ? `${prompt} for ${wallet}` : prompt)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={wallet ? `${prompt} for ${shortMiddle(wallet)}` : prompt}
                  accessibilityState={{ disabled: busy }}
                  style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2], paddingVertical: space[3],
                    paddingHorizontal: space[4], borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface }}
                >
                  <Ionicons name="sparkles-outline" size={15} color={c.agent} />
                  <View style={{ flex: 1 }}>
                    <Txt variant="callout" style={{ fontWeight: "500" }}>{prompt}</Txt>
                    {wallet ? <Txt variant="caption" muted>{`Wallet ${shortMiddle(wallet)}`}</Txt> : null}
                  </View>
                  <Ionicons name="arrow-forward" size={15} color={c.textFaint} />
                </PressableScale>
              </Animated.View>
            );
          })}
        </View>
      ) : null}
      {error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>Could not send that prompt. Try again.</Txt> : null}
    </View>
  );
}
