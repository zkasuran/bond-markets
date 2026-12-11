import { useRef, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import Animated, { FadeInLeft, FadeInRight, ReduceMotion } from "react-native-reanimated";
import { AmbientGlow } from "@/components/motion/Ambient";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { useAndroidKeyboardInset } from "@/hooks/use-keyboard-inset";
import { IdentityStep } from "@/onboarding/IdentityStep";
import { ProtectionStep } from "@/onboarding/ProtectionStep";
import type { StepAction } from "@/onboarding/StepPanel";
import { WalletStep } from "@/onboarding/WalletStep";
import { WatchStep } from "@/onboarding/WatchStep";
import type { ProtectionMethod } from "@/protection/policy";
import { inviteParams, joinRoute } from "@/rooms/invite-links";
import { MARKET_ROOM_TITLES } from "@/rooms/market-room";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";

const STEPS = ["Identity", "Wallet", "Protection", "Watchlist"] as const;

export default function Onboarding() {
  const { c, radius, space } = useTokens();
  const router = useRouter();
  const { room, t } = useLocalSearchParams();
  const invite = inviteParams(room, t);
  const did = useBond((s) => s.identity?.did);
  const keyboardInset = useAndroidKeyboardInset();
  const [step, setStep] = useState(0);
  const [forward, setForward] = useState(true);
  const [choice, setChoice] = useState<ProtectionMethod | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);

  const run: StepAction = async (action, failure) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const problem = await action();
      if (problem) setError(problem);
    } catch {
      setError(failure);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  function go(next: number) {
    Keyboard.dismiss();
    setError(undefined);
    setForward(next > step);
    setStep(next);
  }

  const next = () => go(step + 1);
  function finish() {
    Keyboard.dismiss();
    return run(async () => {
      const bond = useBond.getState();
      if (invite) {
        await bond.completeOnboarding();
        router.replace(joinRoute(invite));
        return;
      }
      const starter = await bond.createRoom(MARKET_ROOM_TITLES.starter, "starter");
      await bond.completeOnboarding();
      router.replace({ pathname: "/room/[roomId]", params: { roomId: starter.id } });
    }, "Could not finish setup. Try again.");
  }

  const actionProps = { busy, error, run };
  const entering = (forward ? FadeInRight : FadeInLeft).springify().damping(20).stiffness(170).reduceMotion(ReduceMotion.System);
  return (
    <Screen edges={["top", "bottom"]}>
      <AmbientGlow intensity={step === 0 ? 0.9 : 0.55} />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1, paddingBottom: keyboardInset, paddingHorizontal: space[5] }}
      >
        <View style={{ minHeight: 60, alignItems: "center", justifyContent: "center", gap: space[2] }}>
          {step > 0 ? (
            <Pressable
              accessibilityRole="button" accessibilityLabel="Back" disabled={busy}
              onPress={() => { if (!inFlight.current) go(step - 1); }}
              style={{ position: "absolute", left: 0, width: 44, minHeight: 44, justifyContent: "center" }}
            >
              <Ionicons name="chevron-back" size={24} color={c.textMuted} />
            </Pressable>
          ) : null}
          <Txt variant="label" color={c.brand}>Step {step + 1} of {STEPS.length} · {STEPS[step]}</Txt>
          <View style={{ flexDirection: "row", gap: 6 }} aria-hidden>
            {STEPS.map((label, index) => (
              <View key={label} style={{
                height: 6, width: index === step ? 24 : 8, borderRadius: radius.pill,
                backgroundColor: index <= step ? c.brand : c.borderStrong,
                opacity: index < step ? 0.5 : 1,
              }} />
            ))}
          </View>
        </View>
        <Animated.View key={step} entering={entering} style={{ flex: 1 }}>
          {step === 0 ? <IdentityStep did={did} onNext={next} /> : null}
          {step === 1 ? <WalletStep {...actionProps} did={did} onNext={next} /> : null}
          {step === 2 ? <ProtectionStep {...actionProps} choice={choice} onChoose={setChoice} onNext={next} /> : null}
          {step === 3 ? <WatchStep {...actionProps} onFinish={finish} hasInvite={!!invite} /> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
