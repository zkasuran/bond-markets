import { Linking } from "react-native";
import { Txt } from "../components/ui/Text";
import { MARKET_ATTRIBUTION } from "./contracts";

export function PoweredByCoingecko() {
  return (
    <Txt
      accessibilityRole="link"
      accessibilityLabel={MARKET_ATTRIBUTION.text}
      variant="caption"
      muted
      style={{ textDecorationLine: "underline" }}
      onPress={() => void Linking.openURL(MARKET_ATTRIBUTION.url).catch(() => undefined)}
    >
      {MARKET_ATTRIBUTION.text}
    </Txt>
  );
}
