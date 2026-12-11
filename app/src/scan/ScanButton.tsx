import { Keyboard } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { PressableScale } from "../components/motion/PressableScale";
import { Button } from "../components/ui/Button";
import { useTokens } from "../theme";

export function ScanButton({ roomId }: { roomId?: string }) {
  const router = useRouter();
  const { c, radius } = useTokens();
  const open = () => {
    Keyboard.dismiss();
    router.push(roomId ? { pathname: "/scan", params: { roomId } } : "/scan");
  };
  if (!roomId) {
    return <Button title="Scan a QR code" onPress={open} left={<Ionicons name="scan-outline" size={20} color={c.onBrand} />} />;
  }
  return (
    <PressableScale onPress={open} accessibilityRole="button" accessibilityLabel="Scan a QR code" testID="composer-scan"
      style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: radius.pill, backgroundColor: c.surfaceAlt }}>
      <Ionicons name="scan-outline" size={21} color={c.brand} />
    </PressableScale>
  );
}
