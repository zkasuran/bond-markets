import { useEffect, useRef, useState } from "react";
import { Keyboard, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { PnlBindingRequired } from "./share";

export function SharePnlButton({ roomId, parentId, onShared }: {
  roomId: string;
  parentId: string | null;
  onShared: () => void;
}) {
  const { c, space } = useTokens();
  const router = useRouter();
  const sharePnl = useBond((state) => state.sharePnl);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const share = async () => {
    if (request.current) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setLoading(true);
    try {
      await sharePnl(roomId, parentId, controller.signal);
      if (!controller.signal.aborted) onShared();
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e : new Error("Could not share PnL. Try again."));
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <View style={{ backgroundColor: c.surface, paddingHorizontal: space[3], borderTopWidth: 1, borderTopColor: c.border }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[1] }}>
        <Button title="Share my PnL" variant="ghost" loading={loading} onPress={() => void share()}
          left={<Ionicons name="analytics-outline" size={17} color={c.brand} />}
          style={{ minHeight: 44, paddingHorizontal: space[2] }} />
        {error instanceof PnlBindingRequired ? (
          <Button title="Open Wallet" variant="secondary" onPress={() => router.push("/wallet")}
            style={{ minHeight: 44, paddingHorizontal: space[2] }} />
        ) : null}
      </View>
      {error ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert" style={{ paddingBottom: space[2] }}>
        {error.message}
      </Txt> : null}
    </View>
  );
}
