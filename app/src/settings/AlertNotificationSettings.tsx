import { useEffect, useRef, useState } from "react";
import { AppState, Switch, View } from "react-native";
import { enableAlertNotifications, getAlertNotificationAccess, type AlertNotificationAccess } from "@/alerts/notifications";
import { ALERT_KIND_LABELS, alertNotificationsEnabled, setAlertNotificationsEnabled } from "@/alerts/preferences";
import { useAlertBanner } from "@/alerts/runtime";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { ALERT_KINDS, type AlertKind } from "@/model/alert";
import { useTokens } from "@/theme";

type Preferences = Record<AlertKind, boolean>;

export function AlertNotificationSettings() {
  const { c, space } = useTokens();
  const [preferences, setPreferences] = useState<Preferences>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<AlertNotificationAccess>("unsupported");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    let active = true;
    void Promise.all(ALERT_KINDS.map(async (kind) => [kind, await alertNotificationsEnabled(kind)] as const))
      .then((entries) => { if (active) setPreferences(Object.fromEntries(entries) as Preferences); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    let active = true;
    const refresh = () => void getAlertNotificationAccess().then((status) => { if (active) setAccess(status); }).catch(() => {});
    refresh();
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") refresh(); });
    return () => { active = false; subscription.remove(); };
  }, []);

  async function update(work: () => Promise<void>, failure: string) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch {
      setError(failure);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function setKind(kind: AlertKind, enabled: boolean) {
    if (!preferences) return;
    void update(async () => {
      await setAlertNotificationsEnabled(kind, enabled);
      setPreferences({ ...preferences, [kind]: enabled });
      if (!enabled && useAlertBanner.getState().notice?.payload.kind === kind) useAlertBanner.setState({ notice: null });
    }, "Could not save alerts. Try again.");
  }

  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading">Alert notifications</Txt>
      <Txt variant="caption" muted>Choose which alerts show a banner or phone notification. Your rooms still receive every alert receipt.</Txt>
      {preferences ? ALERT_KINDS.map((kind) => <View key={kind} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
        <Txt variant="callout" style={{ flex: 1 }}>{ALERT_KIND_LABELS[kind]}</Txt>
        <Switch accessibilityLabel={ALERT_KIND_LABELS[kind]} style={{ minHeight: 44 }} value={preferences[kind]} disabled={busy}
          trackColor={{ true: c.brand, false: c.surfaceAlt }} onValueChange={(enabled) => setKind(kind, enabled)} />
      </View>) : loadFailed ? <Button title="Retry loading notifications" variant="secondary" onPress={() => {
        setLoadFailed(false);
        setAttempt((current) => current + 1);
      }} /> : <Txt variant="caption" muted>Loading notifications…</Txt>}
      {access === "prompt" || access === "settings" ? <Button variant="secondary" disabled={busy}
        title={access === "prompt" ? "Enable phone notifications" : "Open phone notification settings"}
        onPress={() => void update(async () => setAccess(await enableAlertNotifications("explicit")), "Could not open phone notifications. Try again.")} /> : null}
      {error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>{error}</Txt> : null}
    </Card>
  );
}
