import { useRef, useState } from "react";
import { ScrollView, TextInput } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { MAX_INVITE_LINK_LENGTH, joinRoute, parseInviteLink } from "@/rooms/invite-links";
import { useTokens } from "@/theme";

export default function ScanInvite() {
  const { c, space, radius } = useTokens();
  const router = useRouter();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const navigating = useRef(false);

  function inspect(value: string) {
    if (navigating.current) return;
    const invite = parseInviteLink(value);
    if (!invite) {
      setError("That is not a Bond Markets room invite. Scan its QR code or paste the full link.");
      return;
    }
    navigating.current = true;
    setScanning(false);
    router.replace(joinRoute(invite));
  }

  async function startCamera() {
    setError("");
    try {
      if (permission?.granted || (await requestPermission()).granted) setScanning(true);
      else setError("Allow camera access in Settings or paste the invite link below.");
    } catch { setError("The camera could not start. Paste the invite link below."); }
  }

  return (
    <Screen>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space[5], gap: space[4] }}>
        <Txt variant="title">Join a room</Txt>
        <Txt variant="body" muted>Scan the QR code on another phone or paste the invite your room owner sent.</Txt>
        {scanning && permission?.granted ? <CameraView facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => inspect(data)} onMountError={() => { setScanning(false); setError("The camera could not start. Paste the link below."); }}
          style={{ width: "100%", aspectRatio: 1, borderRadius: radius.lg }} /> : <Button title="Scan invite QR" onPress={startCamera} />}
        <TextInput value={text} onChangeText={setText} maxLength={MAX_INVITE_LINK_LENGTH} autoCapitalize="none" autoCorrect={false}
          accessibilityLabel="Room invite link" placeholder="Paste invite link" placeholderTextColor={c.textFaint} returnKeyType="go"
          onSubmitEditing={() => inspect(text)} style={{ backgroundColor: c.surfaceAlt, color: c.text, padding: space[3], borderRadius: radius.md, minHeight: 48 }} />
        {error ? <Txt variant="caption" color={c.tampered}>{error}</Txt> : null}
        <Button title="Open invite" variant="secondary" disabled={!text.trim()} onPress={() => inspect(text)} />
        <Button title="Back to rooms" variant="ghost" onPress={() => router.replace("/")} />
      </ScrollView>
    </Screen>
  );
}
