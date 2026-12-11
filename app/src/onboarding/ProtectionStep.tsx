import { useEffect, useState, type ComponentProps } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PressableScale } from "@/components/motion/PressableScale";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { getBiometricStatus, hasPin, markPinEnrolledInSession, requireAuth, setPin } from "@/protection/gate";
import { useProtection } from "@/protection/LockGate";
import { PinSheet } from "@/protection/PinPad";
import type { ProtectionMethod } from "@/protection/policy";
import { useTokens } from "@/theme";
import { StepPanel, type StepActionProps } from "./StepPanel";

const SAVE_ERROR = "Could not save your app lock. Try again.";
type LockOption = {
  method: ProtectionMethod;
  icon: ComponentProps<typeof Ionicons>["name"];
  label: string;
  description: string;
};

export function ProtectionStep({ choice, onChoose, onNext, busy, error, run }: StepActionProps & {
  choice: ProtectionMethod | null;
  onChoose: (method: ProtectionMethod) => void;
  onNext: () => void;
}) {
  const { c, radius, space } = useTokens();
  const [bioReady, setBioReady] = useState(false);
  const [enroll, setEnroll] = useState<{ step: "choose" } | { step: "confirm"; first: string } | null>(null);
  const [enrollError, setEnrollError] = useState<string>();
  const options: LockOption[] = [
    { method: "none", icon: "lock-open-outline", label: "No app lock", description: "Open the app right away. Wallet approvals still apply." },
    { method: "pin", icon: "keypad-outline", label: "PIN", description: "Use 4 to 6 digits on a keypad that shuffles each time." },
    { method: "biometric", icon: "finger-print", label: "Fingerprint or face", description: bioReady
      ? "Use your phone's biometric unlock with its screen lock as a fallback."
      : "Set up a fingerprint or face in your phone's settings to use this option." },
  ];

  useEffect(() => {
    let current = true;
    void getBiometricStatus().then(({ hasHardware, isEnrolled }) => {
      if (current) setBioReady(hasHardware && isEnrolled);
    });
    return () => { current = false; };
  }, []);

  async function save(method: ProtectionMethod) {
    if (!(await useProtection.getState().setMethod("openApp", method))) return SAVE_ERROR;
    onNext();
  }

  function apply() {
    if (!choice || (choice === "biometric" && !bioReady)) return;
    return run(async () => {
      if (choice === "pin" && !(await hasPin())) {
        setEnrollError(undefined);
        setEnroll({ step: "choose" });
        return;
      }
      if (choice === "biometric") {
        const { policy } = useProtection.getState();
        const probe = await requireAuth("openApp", {
          force: true,
          reason: "turn on biometric unlock for Bond Markets",
          policy: { ...policy, methods: { ...policy.methods, openApp: "biometric" } },
        });
        if (!probe.ok) return "Could not verify biometrics. Try again or pick another option.";
      }
      return save(choice);
    }, SAVE_ERROR);
  }

  function submitPin(pin: string) {
    if (!enroll || busy) return;
    if (enroll.step === "choose") {
      setEnrollError(undefined);
      setEnroll({ step: "confirm", first: pin });
      return;
    }
    if (pin !== enroll.first) {
      setEnrollError("PINs did not match. Try again.");
      setEnroll({ step: "choose" });
      return;
    }
    return run(async () => {
      try {
        await setPin(pin);
        // A new factor cannot approve a protection downgrade in this session.
        markPinEnrolledInSession();
      } catch {
        setEnrollError("Could not save your PIN. Try again.");
        setEnroll({ step: "choose" });
        return;
      }
      setEnroll(null);
      return save("pin");
    }, SAVE_ERROR);
  }

  return (
    <>
      <StepPanel
        title="Protect the app"
        intro="Choose how to unlock Bond Markets. You can change this later in Protection."
        error={error}
        actions={<Button title="Continue" disabled={!choice || (choice === "biometric" && !bioReady)} loading={busy} onPress={apply} />}
      >
        <View accessibilityRole="radiogroup" style={{ gap: space[3] }}>
          {options.map(({ method, icon, label, description }) => {
            const selected = choice === method;
            const disabled = busy || (method === "biometric" && !bioReady);
            return (
              <PressableScale key={method} onPress={() => onChoose(method)} disabled={disabled}
                accessibilityRole="radio" accessibilityLabel={label} accessibilityHint={description} accessibilityState={{ selected, disabled }}
                style={{
                  flexDirection: "row", alignItems: "center", gap: space[3], padding: space[4],
                  borderRadius: radius.lg, borderWidth: 1, borderColor: selected ? c.brand : c.border,
                  backgroundColor: selected ? c.brandSoft : c.surface, opacity: disabled ? 0.55 : 1,
                }}>
                <Ionicons name={icon} size={22} color={selected ? c.brand : c.textMuted} />
                <View style={{ flex: 1, gap: space[1] }}>
                  <Txt variant="heading">{label}</Txt>
                  <Txt variant="caption" muted>{description}</Txt>
                </View>
                <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={20} color={selected ? c.brand : c.textFaint} />
              </PressableScale>
            );
          })}
        </View>
      </StepPanel>
      <PinSheet
        visible={enroll !== null}
        title={enroll?.step === "confirm" ? "Confirm your PIN" : "Choose a PIN"}
        subtitle={enroll?.step === "confirm" ? "Enter it again to confirm." : "Use 4 to 6 digits."}
        error={enrollError}
        submitLabel={enroll?.step === "confirm" ? "Save PIN" : "Next"}
        onSubmit={submitPin}
        onCancel={() => { if (!busy) setEnroll(null); }}
      />
    </>
  );
}
