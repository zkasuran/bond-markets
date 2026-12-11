import { useRef, useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { BondMark } from "@/components/motion/BondMark";
import { PressableScale } from "@/components/motion/PressableScale";
import { Txt } from "@/components/ui/Text";
import { isSolanaAddress } from "@/market/reference";
import type { Membership } from "@/rooms/roles";
import { SCOUT_PROFILE } from "@/rooms/scout";
import { useTokens } from "@/theme";
import { enter } from "@/theme/motion";
import { shortMiddle } from "./receipt";

const PNL_PROMPT = "Show my PnL";
const SCOUT_PROMPTS = ["What is trending on Solana right now?", "Is $BONK safe to hold?", PNL_PROMPT];
const BOND_PROMPTS = ["What is my USDC balance on devnet?", "Quote 1 SOL to USDC on Jupiter", "What skills can you run?"];

export function RoomStarters({ agents, walletAddress, onSend }: {
  agents: Membership[];
  walletAddress: string | null;
  onSend: (body: string, mentions: string[]) => Promise<void>;
}) {
  const { c, space, radius } = useTokens();
  const scout = agents.find((agent) => agent.handle === SCOUT_PROFILE.handle && agent.bridgeId === SCOUT_PROFILE.bridgeId);
  const recipient = scout ?? agents[0];
  const sending = useRef(false);
  const [error, setError] = useState("");

  async function ask(body: string) {
    if (!recipient || sending.current) return;
    sending.current = true;
    setError("");
    try {
      await onSend(body, [recipient.did]);
    } catch {
      setError("Could not send the question. Tap it to try again.");
    } finally {
      sending.current = false;
    }
  }

  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space[6], gap: space[4] }}>
      <Animated.View entering={enter.fade(80)} style={{ height: 104, justifyContent: "center" }}>
        <BondMark size={42} animate rings breathe delay={200} />
      </Animated.View>
      <Animated.View entering={enter.hero(2)} style={{ alignItems: "center", gap: space[2] }}>
        <Txt variant="title" style={{ textAlign: "center" }}>{`Say hi to ${recipient?.displayName ?? "the room"}`}</Txt>
        <Txt variant="body" muted style={{ textAlign: "center", maxWidth: 300 }}>
          {scout ? "Ask @scout about a Solana token or wallet. Its answer stays in the thread with the market data."
            : recipient ? `Tap the @${recipient.displayName} chip below, then send a message.` : "Send the first message."}
        </Txt>
      </Animated.View>
      {recipient ? (
        <View style={{ gap: space[2], alignSelf: "stretch", marginTop: space[2] }}>
          {(scout ? SCOUT_PROMPTS : BOND_PROMPTS).map((prompt, i) => {
            const wallet = prompt === PNL_PROMPT && isSolanaAddress(walletAddress) ? walletAddress : null;
            return (
              <Animated.View key={prompt} entering={enter.row(i + 3)}>
                <PressableScale
                  onPress={() => ask(wallet ? `${prompt} for ${wallet}` : prompt)}
                  accessibilityRole="button"
                  accessibilityLabel={wallet ? `${prompt} for ${shortMiddle(wallet)}` : prompt}
                  style={{ flexDirection: "row", alignItems: "center", gap: space[2], paddingVertical: space[3],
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
          {error ? <Txt variant="caption" color={c.warning}>{error}</Txt> : null}
        </View>
      ) : null}
    </View>
  );
}
