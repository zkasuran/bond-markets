import { useEffect, useRef, useState } from "react";
import { AppState, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { ALERT_KINDS, isAlertThreshold, isAlertWindow, MAX_ALERT_DECIMAL, MAX_ALERT_WINDOW, usesAlertWindow, type AlertKind } from "@/model/alert";
import { useBond, type Room } from "@/state/store";
import { families, touchTarget, useTokens } from "@/theme";
import { createAlertClient } from "./client";
import type { AlertRule } from "./contracts";
import { alertConditionText } from "./description";
import { enableAlertNotifications, getAlertNotificationAccess, type AlertNotificationAccess } from "./notifications";
import { ALERT_KIND_LABELS, alertNotificationsEnabled } from "./preferences";

interface AlertDefaults {
  initialKind?: "price_above" | "price_below";
  initialThreshold?: string;
}

function RoomAlerts({ room, token, initialKind = "price_above", initialThreshold = "" }: { room: Room; token: string } & AlertDefaults) {
  const { c, space, radius } = useTokens();
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const client = did && secretKey ? createAlertClient({ did, secretKey }) : null;
  const queryClient = useQueryClient();
  const queryKey = ["alerts", did, room.id];
  const query = useQuery({
    queryKey,
    enabled: !!client,
    queryFn: () => client?.list(room.id) ?? Promise.reject(new Error("Wait for Bond to open and try again.")),
    retry: false,
  });
  const [kind, setKind] = useState<AlertKind>(initialKind);
  const [threshold, setThreshold] = useState(initialThreshold);
  const [minutes, setMinutes] = useState("15");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [access, setAccess] = useState<AlertNotificationAccess>("unsupported");
  const working = useRef(false);

  useEffect(() => {
    const check = () => { void getAlertNotificationAccess().then(setAccess).catch(() => {}); };
    check();
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") check(); });
    return () => subscription.remove();
  }, []);

  const timed = usesAlertWindow(kind);
  const thresholdLabel = timed ? "Threshold (%)" : "Threshold (USD)";
  const rules = query.data?.filter((rule) => rule.token === token) ?? [];
  const inputStyle = { ...touchTarget, color: c.text, backgroundColor: c.surfaceAlt, borderColor: c.border, borderWidth: 1,
    borderRadius: radius.md, padding: space[3], fontSize: 16, fontFamily: families.mono } as const;

  async function change(id: string, work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(id);
    setMessage("");
    setError("");
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update the alert. Try again."); }
    finally { working.current = false; setBusy(null); }
  }

  function create() {
    if (!client) return;
    const value = threshold.trim().replace(",", ".").replace(/^\./, "0.");
    const windowMinutes = timed ? Number(minutes) : null;
    if (!isAlertThreshold(kind, value)) {
      setError(kind === "liquidity_drop_pct" ? "Enter a percentage above zero and up to 100." : "Enter a number greater than zero.");
      return;
    }
    if (timed && (!/^\d{1,2}$/.test(minutes) || !isAlertWindow(windowMinutes))) {
      setError(`Enter a whole number from 1 to ${MAX_ALERT_WINDOW} minutes.`);
      return;
    }
    void change("create", async () => {
      const rule = await client.create({ room: room.id, token, kind, threshold: value, windowMinutes });
      queryClient.setQueryData<AlertRule[]>(queryKey, (current) => [...(current ?? []), rule]);
      void queryClient.invalidateQueries({ queryKey });
      setThreshold("");
      setMessage("Alert set. Bond will post it here when the condition is met.");
      try { if (await alertNotificationsEnabled(kind)) setAccess(await enableAlertNotifications("first-create")); }
      catch { setAccess("settings"); }
    });
  }

  function remove(id: string) {
    if (!client) return;
    void change(id, async () => {
      await client.remove(id);
      queryClient.setQueryData<AlertRule[]>(queryKey, (current) => current?.filter((rule) => rule.id !== id));
      void queryClient.invalidateQueries({ queryKey });
      setMessage("Alert removed.");
    });
  }

  return (
    <>
      <Txt variant="caption" muted>Bond posts a signed receipt in this room when the condition is met.</Txt>
      <View accessibilityRole="radiogroup" accessibilityLabel="Alert condition" style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        {ALERT_KINDS.map((choice) => (
          <Pressable key={choice} accessibilityRole="radio" accessibilityLabel={ALERT_KIND_LABELS[choice]} accessibilityState={{ checked: choice === kind }}
            disabled={busy !== null} onPress={() => setKind(choice)}
            style={{ ...touchTarget, justifyContent: "center", backgroundColor: choice === kind ? c.brandSoft : c.surfaceAlt, borderRadius: radius.pill,
              borderColor: choice === kind ? c.brand : c.border, borderWidth: 1, paddingHorizontal: space[3], paddingVertical: space[2] }}>
            <Txt variant="caption" color={choice === kind ? c.brand : c.text}>{ALERT_KIND_LABELS[choice]}</Txt>
          </Pressable>
        ))}
      </View>
      <View style={{ gap: space[1] }}>
        <Txt variant="label" muted>{thresholdLabel}</Txt>
        <TextInput accessibilityLabel={thresholdLabel} value={threshold} onChangeText={setThreshold}
          editable={busy === null} keyboardType="decimal-pad" placeholder={timed ? "5" : "0.25"}
          placeholderTextColor={c.textFaint} maxLength={MAX_ALERT_DECIMAL} style={inputStyle} />
      </View>
      {timed ? (
        <View style={{ gap: space[1] }}>
          <Txt variant="label" muted>Window in minutes</Txt>
          <TextInput accessibilityLabel="Window in minutes" value={minutes} onChangeText={setMinutes}
            editable={busy === null} keyboardType="number-pad" maxLength={2} style={inputStyle} />
        </View>
      ) : null}
      {error ? <Txt variant="caption" accessibilityLiveRegion="polite" color={c.tampered}>{error}</Txt> : null}
      {message ? <Txt variant="caption" accessibilityLiveRegion="polite" color={c.verified}>{message}</Txt> : null}
      <Button title="Create alert" testID="create-price-alert" onPress={create} loading={busy === "create"}
        disabled={!client || !threshold.trim() || (busy !== null && busy !== "create")} />
      <Txt variant="heading" accessibilityRole="header">Your alerts for this token</Txt>
      {query.isPending && client ? <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading alerts" style={{ height: 36, borderRadius: radius.md, backgroundColor: c.surfaceSunken }} /> : null}
      {query.isError ? <>
        <Txt variant="caption" color={c.tampered}>{query.error.message}</Txt>
        <Button title="Retry loading alerts" variant="secondary" onPress={() => void query.refetch()} />
      </> : null}
      {query.isSuccess && rules.length === 0 ? <Txt variant="caption" muted>No alerts for this token in this room.</Txt> : null}
      {rules.map((rule) => (
        <View key={rule.id} style={{ flexDirection: "row", alignItems: "center", gap: space[2], backgroundColor: c.surfaceAlt,
          borderRadius: radius.md, paddingLeft: space[3] }}>
          <Txt variant="caption" style={{ flex: 1 }}>{alertConditionText(rule)}</Txt>
          <Button title="Remove" accessibilityLabel={`Remove alert: ${alertConditionText(rule)}`} testID={`remove-alert-${rule.id}`} variant="ghost" onPress={() => remove(rule.id)}
            loading={busy === rule.id} disabled={busy !== null && busy !== rule.id} />
        </View>
      ))}
      {rules.length > 0 && (access === "prompt" || access === "settings") ? (
        <Button title={access === "settings" ? "Open notification settings" : "Enable phone notifications"} variant="secondary"
          onPress={() => void change("permission", async () => setAccess(await enableAlertNotifications("explicit")))}
          loading={busy === "permission"} disabled={busy !== null && busy !== "permission"} />
      ) : null}
    </>
  );
}

export function AlertSheet({ token, roomId, name, close, initialKind, initialThreshold }: {
  token: string; roomId?: string; name?: string; close: () => void;
} & AlertDefaults) {
  const { c, space, radius } = useTokens();
  const rooms = useBond((s) => s.rooms);
  const [selected, setSelected] = useState(() => rooms.some((room) => room.id === roomId) ? roomId : rooms.length === 1 ? rooms[0].id : undefined);
  const room = rooms.find((room) => room.id === selected);
  return (
    <Modal visible transparent onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <SafeAreaView accessibilityViewIsModal edges={["bottom"]} style={{ maxHeight: "90%", backgroundColor: c.surface,
          borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space[5], gap: space[3] }}>
            <Txt variant="label" accessibilityRole="header" color={c.brand}>Room alerts</Txt>
            <Txt variant="title">{name || `${token.slice(0, 6)}…${token.slice(-4)}`}</Txt>
            {room ? <>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <Txt variant="callout" style={{ flex: 1 }}>{room.title}</Txt>
                {rooms.length > 1 ? <Button title="Change room" variant="ghost" onPress={() => setSelected(undefined)} /> : null}
              </View>
              <RoomAlerts key={room.id} room={room} token={token} initialKind={initialKind} initialThreshold={initialThreshold} />
            </> : rooms.length > 0 ? <>
              <Txt variant="body" muted>Choose where to post this alert.</Txt>
              {rooms.map((room) => <Button key={room.id} title={room.title} variant="secondary" onPress={() => setSelected(room.id)} />)}
            </> : <Txt variant="body" muted>Create or join a room to set a price alert.</Txt>}
            <Button title="Close" variant="ghost" onPress={close} />
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

export function TokenAlertButton({ address, roomId, name }: { address: string; roomId?: string; name?: string }) {
  const { c } = useTokens();
  const [open, setOpen] = useState(false);
  return <>
    <Button title="Set alert" variant="secondary" testID="set-price-alert" onPress={() => setOpen(true)}
      left={<Ionicons name="notifications-outline" size={18} color={c.brand} />} />
    {open ? <AlertSheet token={address} roomId={roomId} name={name} close={() => setOpen(false)} /> : null}
  </>;
}
