import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, StyleSheet, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Button } from "../components/ui/Button";
import { Txt } from "../components/ui/Text";
import { useTokens } from "../theme";

export function ScanCamera({ onCode }: { onCode: (data: string) => void }) {
  const { c, space, radius } = useTokens();
  const [permission, request, refresh] = useCameraPermissions({ get: false });
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const handled = useRef(false);

  useEffect(() => {
    handled.current = false;
    void refresh().catch(() => setError("Could not check camera access. Try again."));
    return () => { handled.current = true; };
  }, [refresh]);

  if (error) {
    return (
      <View style={{ gap: space[3] }}>
        <Txt accessibilityLiveRegion="polite">{error}</Txt>
        <Button title="Try camera again" onPress={() => {
          handled.current = false;
          setError(undefined);
          void refresh().catch(() => setError("Could not check camera access. Try again."));
        }} />
      </View>
    );
  }
  if (!permission) return <ActivityIndicator color={c.brand} accessibilityLabel="Checking camera access" />;
  if (!permission.granted) {
    const settings = !permission.canAskAgain;
    return (
      <View style={{ gap: space[3] }}>
        <Txt variant="heading">Camera access</Txt>
        <Txt muted>Bond uses the camera to read the QR code in front of you. Camera images stay on this phone.</Txt>
        {settings ? <Txt variant="caption" muted>Allow camera access in your phone settings. Then return here to scan.</Txt> : null}
        <Button title={settings ? "Open settings" : "Allow camera"} loading={asking} onPress={async () => {
          setAsking(true);
          try {
            if (settings) await Linking.openSettings();
            else await request();
          } catch {
            setError("Could not open camera permissions. Try again.");
          } finally {
            setAsking(false);
          }
        }} />
      </View>
    );
  }
  return (
    <View style={{ gap: space[3] }}>
      <View style={{ aspectRatio: 1, width: "100%", maxWidth: 420, alignSelf: "center", backgroundColor: c.surfaceSunken, overflow: "hidden", borderRadius: radius.xl }}>
        <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onMountError={() => {
            handled.current = true;
            setError("The camera could not start. Close any other app using it and try again.");
          }}
          onBarcodeScanned={({ type, data, raw }) => {
            if (handled.current || type !== "qr") return;
            handled.current = true;
            // Android's data is ML Kit's display value. Validate the encoded payload.
            onCode(raw ?? data);
          }}
        />
        <View pointerEvents="none" style={{ position: "absolute", inset: "15%", borderWidth: 2, borderColor: c.brand, borderRadius: radius.lg }} />
      </View>
      <Txt muted style={{ textAlign: "center" }}>Fit one QR code inside the frame.</Txt>
    </View>
  );
}
