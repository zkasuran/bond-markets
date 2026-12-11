import { useRef, useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { BondMark } from "@/components/motion/BondMark";
import { PressableScale } from "@/components/motion/PressableScale";
import { Txt } from "@/components/ui/Text";
import { roomStarters } from "@/rooms/market-room";
import type { Membership } from "@/rooms/roles";
import { useTokens } from "@/theme";
import { enter } from "@/theme/motion";

export function RoomStarters({ agents, onSend }: {
  agents: Membership[];
  onSend: (body: string, mentions: string[]) => Promise<void>;
}) {
  const { c, radius, space } = useTokens();
  const { agent, market, prompts } = roomStarters(agents);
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
          {market ? "Meet @scout" : agent ? `Say hi to ${agent.displayName}` : "Start the conversation"}
        </Txt>
        <Txt variant="body" muted style={{ textAlign: "center", maxWidth: 300 }}>
          {market ? "Ask Scout about a Solana price, token safety or what's trending. The reply includes its data source."
            : agent ? "Tap an agent chip below or start with one of these prompts." : "Send a signed message to start this thread."}
        </Txt>
      </Animated.View>
      {agent ? (
        <View style={{ gap: space[2], alignSelf: "stretch" }}>
          {prompts.map((prompt, index) => (
            <Animated.View key={prompt} entering={enter.row(index + 3)}>
              <PressableScale onPress={() => send(prompt)} disabled={busy} accessibilityRole="button" accessibilityLabel={prompt}
                accessibilityState={{ disabled: busy }}
                style={{
                  minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2],
                  paddingVertical: space[3], paddingHorizontal: space[4], borderRadius: radius.lg,
                  borderWidth: 1, borderColor: c.border, backgroundColor: c.surface,
                }}>
                <Ionicons name="sparkles-outline" size={15} color={c.agent} />
                <Txt variant="callout" style={{ flex: 1 }}>{prompt}</Txt>
                <Ionicons name="arrow-forward" size={15} color={c.textFaint} />
              </PressableScale>
            </Animated.View>
          ))}
        </View>
      ) : null}
      {error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>Could not send that prompt. Try again.</Txt> : null}
    </View>
  );
}
