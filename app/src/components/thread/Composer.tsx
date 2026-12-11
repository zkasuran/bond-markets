import { useEffect, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, TextInput, View, ScrollView } from "react-native";
import { getLocales } from "expo-localization";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  FadeInDown,
  FadeOutDown,
  ReduceMotion,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import type { BondNode } from "@/model/node";
import type { TokenCardSnapshot } from "@/model/token-card";
import type { SuggestedToken } from "@/market/token-search";
import type { Membership } from "@/rooms/roles";
import { touchTarget, useTokens } from "@/theme";
import { spring } from "@/theme/motion";
import { Txt } from "@/components/ui/Text";
import { PressableScale } from "@/components/motion/PressableScale";
import { ScanButton } from "@/scan/ScanButton";
import { completeMention, mentionQuery, suggestAgents, typedMentions } from "@/rooms/agents";
import { TokenCardOffer, useTokenCardOffer } from "./TokenCardOffer";
import { TokenSuggestions } from "./TokenSuggestions";
import { cashtagQuery, parseComposerCommand, type ComposerCommand } from "./composer-commands";

const commandLabels = { price: "Show token price", safety: "Check token safety", call: "Review call",
  alert: "Review price alert", split: "Split a bill", pnl: "Review wallet PnL" };

/** The send button wakes up when there is something to send: it grows, turns mint and the
 *  arrow lifts. Empty, it rests small and quiet. */
function SendButton({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
  const { c } = useTokens();
  const t = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    t.set(withSpring(active ? 1 : 0, spring.bouncy));
  }, [active, t]);
  const shell = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(t.get(), [0, 1], [c.surfaceSunken, c.brand]),
    transform: [{ scale: 0.88 + t.get() * 0.12 }],
  }));
  const arrow = useAnimatedStyle(() => ({ opacity: 0.55 + t.get() * 0.45, transform: [{ translateY: (1 - t.get()) * 3 }] }));
  return (
    <PressableScale
      testID="composer-send"
      onPress={onPress}
      disabled={!active}
      accessibilityRole="button"
      accessibilityState={{ disabled: !active }}
      accessibilityLabel={label}
      pressedScale={0.88}
    >
      <Animated.View style={[{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" }, shell]}>
        <Animated.View style={arrow}>
          <Ionicons name="arrow-up" size={21} color={active ? c.onBrand : c.textFaint} />
        </Animated.View>
      </Animated.View>
    </PressableScale>
  );
}

export function Composer({
  roomId,
  agents,
  initialDraft,
  replyingTo,
  onCancelReply,
  onSend,
  onRequestPay,
  onCommand,
}: {
  roomId?: string;
  agents: Membership[];
  initialDraft?: { text: string; mention: string; textOnlyMint: string };
  replyingTo: BondNode | null;
  onCancelReply: () => void;
  onSend: (body: string, mentions: string[], tokenCard?: TokenCardSnapshot) => void | Promise<unknown>;
  /** Open the in-thread USDC pay sheet. Omitted on surfaces that cannot pay. */
  onRequestPay?: () => void;
  onCommand?: (command: ComposerCommand) => void;
}) {
  const { c, space, radius } = useTokens();
  const [text, setText] = useState(initialDraft?.text ?? "");
  const [mentions, setMentions] = useState<string[]>(initialDraft ? [initialDraft.mention] : []);
  const [focused, setFocused] = useState(false);
  const [literal, setLiteral] = useState(false);
  const [picked, setPicked] = useState<{ prefix: string; mint: string }>();
  const [phoneCurrency] = useState(() => getLocales()?.[0]?.currencyCode);
  const command = !literal && onCommand ? parseComposerCommand(text, phoneCurrency) : null;
  const prefix = cashtagQuery(text);
  const offer = useTokenCardOffer(command || literal ? "" : text, {
    selectedMint: command || literal ? undefined : picked?.mint,
    initialTextOnlyMint: initialDraft?.textOnlyMint,
  });
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const toggle = (did: string) =>
    setMentions((m) => (m.includes(did) ? m.filter((x) => x !== did) : [...m, did]));

  function edit(value: string) {
    setText(value);
    setSendError(null);
    setLiteral(false);
    if (!value) offer.reset();
    // Keep the mint while the completed tag is still a whole word in the draft.
    if (picked && !(value.startsWith(picked.prefix) && /^(?:$|[\s.,;:!?])/.test(value.slice(picked.prefix.length)))) setPicked(undefined);
  }

  function pickToken(token: SuggestedToken) {
    if (prefix === null || sending.current) return;
    const tag = token.symbol && /^[a-z][a-z0-9]{0,15}$/i.test(token.symbol) ? `$${token.symbol}` : token.address;
    const completed = text.slice(0, text.lastIndexOf("$")) + tag;
    edit(`${completed} `);
    setPicked({ prefix: completed, mint: token.address });
    offer.reset();
  }

  const send = async () => {
    const body = text.trim();
    if (!body || sending.current || command?.kind === "invalid" || (offer.offered && !offer.snapshot)) return;
    sending.current = true;
    setBusy(true);
    setSendError(null);
    try {
      if (command && onCommand) {
        Keyboard.dismiss();
        onCommand(picked && "token" in command ? { ...command, token: { kind: "mint", address: picked.mint } } : command);
      } else if (offer.offered) await onSend(body, mentions, await offer.atSend());
      else await onSend(body, mentions);
      setText("");
      setMentions([]);
      setLiteral(false);
      setPicked(undefined);
      offer.reset();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Could not send. Try again.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const hasText = text.trim().length > 0;
  const action = command && command.kind !== "invalid" ? commandLabels[command.kind] : null;
  // Agents named in the text (@handle or @Name) light up like a tapped chip, so it is clear
  // who will answer. Typing "@" opens suggestions; picking one inserts "@handle ".
  const typed = typedMentions(text, agents);
  const addressed = new Set([...mentions, ...typed]);
  const query = mentionQuery(text);
  const suggestions = query === null ? [] : suggestAgents(query, agents).slice(0, 5);

  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: c.border,
        backgroundColor: c.surface,
        paddingHorizontal: space[3],
        paddingTop: space[2],
        paddingBottom: space[3],
        gap: space[2],
      }}
    >
      {replyingTo ? (
        <Animated.View
          entering={FadeInDown.duration(180).reduceMotion(ReduceMotion.System)}
          exiting={FadeOutDown.duration(140).reduceMotion(ReduceMotion.System)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: space[2],
            backgroundColor: c.surfaceAlt,
            borderRadius: radius.md,
            borderLeftWidth: 3,
            borderLeftColor: c.brand,
            paddingHorizontal: space[3],
            paddingVertical: space[2],
          }}
        >
          <Ionicons name="return-down-forward" size={14} color={c.brand} />
          <Txt variant="caption" muted style={{ flex: 1 }} numberOfLines={1}>
            Replying to {replyingTo.author.displayName}
          </Txt>
          <Pressable onPress={onCancelReply} style={{ ...touchTarget, alignItems: "center", justifyContent: "center" }} accessibilityRole="button" accessibilityLabel="Cancel reply">
            <Ionicons name="close" size={16} color={c.textFaint} />
          </Pressable>
        </Animated.View>
      ) : null}

      {offer.offered ? <TokenCardOffer offer={offer} roomId={roomId} parentId={replyingTo?.id} sending={busy} error={sendError} /> : null}
      {!offer.offered && sendError ? <Txt variant="caption" color={c.warning} accessibilityRole="alert">{sendError}</Txt> : null}

      {command?.kind === "invalid" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Txt variant="caption" muted style={{ flex: 1 }}>{command.hint}</Txt>
          <Pressable accessibilityRole="button" accessibilityLabel="Use command as plain text" onPress={() => setLiteral(true)} style={{ ...touchTarget, justifyContent: "center" }}>
            <Txt variant="caption" color={c.brand}>Text only</Txt>
          </Pressable>
        </View>
      ) : action ? <Txt variant="caption" color={c.brand}>{action}</Txt> : null}
      {prefix !== null && !literal && !busy ? <TokenSuggestions prefix={prefix} onPick={pickToken} /> : null}

      {suggestions.length > 0 ? (
        <View
          accessibilityRole="menu"
          accessibilityLabel="Agent suggestions"
          style={{
            backgroundColor: c.surfaceAlt,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: c.border,
            overflow: "hidden",
          }}
        >
          {suggestions.map((a, i) => (
            <Pressable
              key={a.did}
              onPress={() => edit(completeMention(text, a.handle ?? a.displayName))}
              accessibilityRole="menuitem"
              accessibilityLabel={`Address ${a.displayName}${a.handle ? `, @${a.handle}` : ""}`}
              style={({ pressed }) => ({
                ...touchTarget,
                flexDirection: "row",
                alignItems: "center",
                gap: space[2],
                paddingHorizontal: space[3],
                paddingVertical: space[2],
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: c.border,
                backgroundColor: pressed ? c.surfaceSunken : "transparent",
              })}
            >
              <Ionicons name="sparkles" size={14} color={c.agent} />
              <Txt variant="callout" numberOfLines={1} style={{ flexShrink: 1 }}>
                {a.displayName}
              </Txt>
              {a.handle ? (
                <Txt variant="caption" faint numberOfLines={1}>
                  @{a.handle}
                </Txt>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}

      {agents.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space[2] }} keyboardShouldPersistTaps="handled">
          {agents.map((a) => {
            const on = addressed.has(a.did);
            return (
              <PressableScale
                key={a.did}
                onPress={() => toggle(a.did)}
                accessibilityRole="button"
                accessibilityState={{ selected: on, checked: on }}
                accessibilityLabel={`Mention ${a.displayName}`}
                pressedScale={0.92}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  backgroundColor: on ? c.agent : c.agentSoft,
                  borderWidth: 1,
                  borderColor: on ? c.agent : c.agent + "33",
                  paddingHorizontal: space[3],
                  paddingVertical: 6,
                  borderRadius: radius.pill,
                }}
              >
                <Ionicons name={on ? "sparkles" : "at"} size={13} color={on ? c.onBrand : c.agent} />
                <Txt variant="caption" color={on ? c.onBrand : c.agent} style={{ fontWeight: "600" }}>
                  {a.displayName}
                </Txt>
              </PressableScale>
            );
          })}
        </ScrollView>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: space[2] }}>
        {roomId ? <ScanButton roomId={roomId} /> : null}
        {onRequestPay ? (
          <PressableScale
            testID="composer-pay"
            onPress={onRequestPay}
            accessibilityRole="button"
            accessibilityLabel="Send USDC or split a bill"
            pressedScale={0.88}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: c.brandSoft,
              borderWidth: 1,
              borderColor: c.brand + "40",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons name="logo-usd" size={19} color={c.brand} />
          </PressableScale>
        ) : null}
        <TextInput
          accessibilityLabel="Room message"
          value={text}
          editable={!busy}
          onChangeText={edit}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={
            addressed.size ? "Message your agent…" : "Message, @agent, $token or /command"
          }
          placeholderTextColor={c.textFaint}
          multiline
          // react-native-web renders a two-row textarea by default; one row matches native.
          numberOfLines={Platform.OS === "web" ? 1 : undefined}
          style={{
            flex: 1,
            maxHeight: 120,
            minHeight: 44,
            color: c.text,
            backgroundColor: c.surfaceAlt,
            borderWidth: 1,
            borderColor: focused ? c.brand + "66" : c.border,
            borderRadius: 22,
            paddingHorizontal: space[4],
            paddingTop: 11,
            paddingBottom: 11,
            fontSize: 16,
            // The focus state is the mint border; drop the browser's own ring on web.
            outlineWidth: 0,
          }}
        />
        <SendButton active={hasText && !busy && command?.kind !== "invalid" && (!offer.offered || !!offer.snapshot)}
          label={action ?? (offer.offered ? "Send token card" : "Send message")} onPress={send} />
      </View>
    </View>
  );
}
