// LockGate blocks the app behind the openApp trigger and re-locks when the app returns
// from the background. It hosts the one PIN sheet that every PIN guarded action shares.
// useProtection is the store the settings screen and this gate both read, so the policy on
// screen and the policy the gate enforces are the same object.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, type AppStateStatus, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { create } from "zustand";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { Button } from "@/components/ui/Button";
import { useTokens } from "@/theme";
import { PinSheet } from "./PinPad";
import {
  authorizePolicyChange,
  getLastAuthAt,
  isWithinGrace,
  markPinEnrolledInSession,
  requireAuth,
  setPin,
  setPinPrompter,
  type AuthOutcome,
  type PinPromptRequest,
} from "./gate";
import {
  DEFAULT_POLICY,
  loadProtectionPolicy,
  saveProtectionPolicy,
  type ProtectionMethod,
  type ProtectionPolicy,
  type Trigger,
} from "./policy";

interface ProtectionStore {
  policy: ProtectionPolicy;
  ready: boolean;
  hydrate: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Apply a policy change. Returns false when a protection-weakening change was not approved
   *  with the current factor, in which case nothing is persisted. */
  setPolicy: (
    patch: Partial<ProtectionPolicy> | ((p: ProtectionPolicy) => ProtectionPolicy),
  ) => Promise<boolean>;
  setMethod: (trigger: Trigger, method: ProtectionMethod) => Promise<boolean>;
}

export const useProtection = create<ProtectionStore>((set, get) => ({
  policy: { ...DEFAULT_POLICY, methods: { ...DEFAULT_POLICY.methods } },
  ready: false,
  hydrate: async () => {
    if (get().ready) return;
    set({ policy: await loadProtectionPolicy(), ready: true });
  },
  refresh: async () => {
    set({ policy: await loadProtectionPolicy(), ready: true });
  },
  setPolicy: async (patch) => {
    const current = get().policy;
    const next = typeof patch === "function" ? patch(current) : { ...current, ...patch };
    // Lowering the barrier (a weaker method, a higher spend threshold or a longer window) must be
    // re-authenticated with the current factor before it takes effect.
    const decision = await authorizePolicyChange(current, next);
    if (!decision.ok) return false;
    const saved = await saveProtectionPolicy(next);
    set({ policy: saved });
    return true;
  },
  setMethod: async (trigger, method) => {
    return get().setPolicy((p) => ({ ...p, methods: { ...p.methods, [trigger]: method } }));
  },
}));

interface PinReq extends PinPromptRequest {
  resolve: (pin: string | null) => void;
}

export function LockGate({ children }: { children: ReactNode }) {
  const { c, space, radius } = useTokens();
  const ready = useProtection((s) => s.ready);
  const hydrate = useProtection((s) => s.hydrate);
  const openAppMethod = useProtection((s) => s.policy.methods.openApp);
  const reauthWindowSec = useProtection((s) => s.policy.reauthWindowSec);

  const [unlocked, setUnlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attemptError, setAttemptError] = useState<string | null>(null);
  const [needsPinSetup, setNeedsPinSetup] = useState(false);
  const [enroll, setEnroll] = useState<null | { step: "choose" | "confirm"; first: string }>(null);
  const [enrollError, setEnrollError] = useState<string | null>(null);
  const [pinReq, setPinReq] = useState<PinReq | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const busyRef = useRef(false);
  // The openApp method the gate last saw once the stored policy was loaded. Null until then, so
  // the policy read at launch never counts as a change and a guarded app always prompts at start.
  const [seenMethod, setSeenMethod] = useState<ProtectionMethod | null>(null);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // Host the one PIN sheet for the whole app. Any requireAuth that needs a PIN, from the
  // lock screen or from a spend deep in the store, resolves through this.
  useEffect(() => {
    setPinPrompter((req) => new Promise<string | null>((resolve) => {
      setPinError(null);
      setPinReq({ ...req, resolve });
    }));
    return () => setPinPrompter(null);
  }, []);

  // Map a fail-closed unlock outcome to the lock-screen message. no_pin means there is no
  // biometric hardware and no PIN, so the only way forward is to set a PIN right here.
  const mapUnlockFailure = useCallback((outcome: AuthOutcome, note?: string) => {
    if (outcome === "no_pin") {
      setNeedsPinSetup(true);
      setAttemptError("Set a PIN to unlock Bond. This device has no biometric fallback.");
    } else if (outcome === "locked_out") {
      setAttemptError(
        note ? `Locked out. ${note.charAt(0).toUpperCase()}${note.slice(1)}.` : "Too many attempts. Try again shortly.",
      );
    } else {
      setAttemptError(
        outcome === "cancelled" ? "Authentication cancelled." : "Could not verify. Try again.",
      );
    }
  }, []);

  const onEnrollSubmit = useCallback(
    async (pin: string) => {
      if (!enroll) return;
      if (enroll.step === "choose") {
        setEnrollError(null);
        setEnroll({ step: "confirm", first: pin });
        return;
      }
      if (pin !== enroll.first) {
        setEnrollError("PINs did not match. Try again.");
        setEnroll({ step: "choose", first: "" });
        return;
      }
      try {
        await setPin(pin);
        // This PIN was set through the lock-screen bootstrap, which unlocks the session without
        // proving a prior owner factor. Mark it so it cannot later authenticate a protection
        // downgrade: a factor enrolled in this same flow is not evidence the owner is present.
        markPinEnrolledInSession();
      } catch (e) {
        setEnrollError(String((e as Error)?.message ?? e));
        setEnroll({ step: "choose", first: "" });
        return;
      }
      // Setting a PIN proves control of the device, so it unlocks this session. The PIN is
      // now the biometric fallback on every later open.
      setEnroll(null);
      setEnrollError(null);
      setNeedsPinSetup(false);
      setAttemptError(null);
      setUnlocked(true);
    },
    [enroll],
  );

  const onEnrollCancel = useCallback(() => {
    setEnroll(null);
    setEnrollError(null);
  }, []);

  const unlock = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setAttemptError(null);
    try {
      const r = await requireAuth("openApp");
      if (r.ok) {
        setUnlocked(true);
        setNeedsPinSetup(false);
      } else {
        mapUnlockFailure(r.outcome, r.note);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [mapUnlockFailure]);

  // The lock is derived, not stored, so the effect below never sets state synchronously: it
  // only kicks off the async prompt when the app is ready, openApp is guarded and we are not
  // already unlocked. On success unlock() flips unlocked; a failure leaves the retry button.
  // Turning the app lock on from inside the app (onboarding or Protection settings) happens in a
  // session the owner is already using, so it arms the lock for the next open instead of locking
  // them out on the spot. Only a change from "none" seen after load counts; launch never does.
  // Adjusted during render (React's "state from a changed prop" pattern), so the lock overlay
  // never flashes for a frame before the session is marked unlocked.
  if (ready && seenMethod !== openAppMethod) {
    if (seenMethod === "none" && openAppMethod !== "none") setUnlocked(true);
    setSeenMethod(openAppMethod);
  }
  const showLock = !ready || (openAppMethod !== "none" && !unlocked);

  useEffect(() => {
    if (!ready || openAppMethod === "none" || unlocked) return;
    void unlock();
  }, [ready, openAppMethod, unlocked, unlock]);

  // Re-lock when the app returns to the foreground, unless a recent unlock is still inside
  // its grace window. Dropping unlocked re-arms the effect above, which re-prompts.
  useEffect(() => {
    if (!ready || openAppMethod === "none") return;
    let prev = AppState.currentState;
    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      const returned = (prev === "background" || prev === "inactive") && next === "active";
      prev = next;
      if (!returned) return;
      if (isWithinGrace(getLastAuthAt("openApp"), reauthWindowSec)) return;
      setUnlocked(false);
    });
    return () => sub.remove();
  }, [ready, openAppMethod, reauthWindowSec]);

  const onPinSubmit = (pin: string) => {
    const req = pinReq;
    setPinReq(null);
    req?.resolve(pin);
  };
  const onPinCancel = () => {
    const req = pinReq;
    setPinReq(null);
    req?.resolve(null);
  };

  const pinSheet = (
    <PinSheet
      visible={pinReq !== null}
      title={pinReq?.title ?? "Enter your PIN"}
      subtitle={pinReq?.subtitle}
      error={pinError}
      submitLabel="Unlock"
      onSubmit={onPinSubmit}
      onCancel={onPinCancel}
    />
  );

  const enrollSheet = (
    <PinSheet
      visible={enroll !== null}
      title={enroll?.step === "confirm" ? "Confirm your PIN" : "Choose a PIN"}
      subtitle={
        enroll?.step === "confirm"
          ? "Enter it again to confirm."
          : "At least 4 digits. Unlocks Bond when biometrics are unavailable."
      }
      error={enrollError}
      submitLabel={enroll?.step === "confirm" ? "Save PIN" : "Next"}
      onSubmit={(pin) => void onEnrollSubmit(pin)}
      onCancel={onEnrollCancel}
    />
  );

  // The lock is an opaque overlay rendered ON TOP of children, not a replacement for them.
  // Swapping the whole navigator out while the app routes (the onboarding redirect in the
  // root layout fires router.replace at launch) left React Navigation reconciling a route
  // against a navigator that was no longer mounted, which looped setState until the render
  // depth tripped. Keeping children mounted under the cover ends that loop, and the solid
  // full-screen panel still blocks sight and touch of the app behind it until auth passes.
  const lockOverlay = showLock ? (
      <View style={[StyleSheet.absoluteFill, styles.overlay, { backgroundColor: c.bg }]}>
        <Screen>
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: space[5], padding: space[6] }}>
            <View
              style={{
                width: 88,
                height: 88,
                borderRadius: radius.pill,
                backgroundColor: c.brandSoft,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Ionicons name="lock-closed" size={40} color={c.brand} />
            </View>
            <View style={{ alignItems: "center", gap: space[2] }}>
              <Txt variant="title">Bond is locked</Txt>
              <Txt variant="body" muted style={{ textAlign: "center" }}>
                {openAppMethod === "pin"
                  ? "Enter your PIN to continue."
                  : "Confirm it is you to continue."}
              </Txt>
              {attemptError ? (
                <Txt variant="caption" color={c.tampered} style={{ textAlign: "center" }}>
                  {attemptError}
                </Txt>
              ) : null}
            </View>
            {ready ? (
              needsPinSetup ? (
                <Button
                  title="Set a PIN"
                  variant="primary"
                  onPress={() => {
                    setEnrollError(null);
                    setEnroll({ step: "choose", first: "" });
                  }}
                  left={<Ionicons name="keypad" size={16} color={c.onBrand} />}
                />
              ) : (
                <Button
                  title="Unlock"
                  variant="primary"
                  loading={busy}
                  onPress={() => void unlock()}
                  left={<Ionicons name="finger-print" size={16} color={c.onBrand} />}
                />
              )
            ) : null}
          </View>
        </Screen>
      </View>
  ) : null;

  return (
    <>
      <View style={{ flex: 1 }} pointerEvents={showLock ? "none" : "auto"} accessibilityElementsHidden={showLock}
        importantForAccessibility={showLock ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {lockOverlay}
      {pinSheet}
      {enrollSheet}
    </>
  );
}

const styles = StyleSheet.create({
  // A high elevation and zIndex keep the lock above every mounted screen on native and web,
  // so no late-mounting route can paint over it while the app is locked.
  overlay: { zIndex: 1000, elevation: 1000 },
});
