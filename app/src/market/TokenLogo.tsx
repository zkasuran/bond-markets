import { memo, useState } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";

export const TokenLogo = memo(function TokenLogo({ imageUrl, symbol, size = 48 }: {
  imageUrl?: string | null;
  symbol?: string | null;
  size?: number;
}) {
  const { c, radius } = useTokens();
  const [failed, setFailed] = useState(false);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, backgroundColor: c.surfaceAlt, borderRadius: radius.md,
      alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
      {!failed && imageUrl?.startsWith("https://") ? (
        <Image source={{ uri: imageUrl }} style={{ width: size, height: size }} contentFit="contain"
          cachePolicy="memory-disk" onError={() => setFailed(true)} />
      ) : (
        <Txt allowFontScaling={false} variant="heading" color={c.verified} style={{ fontSize: size / 2, lineHeight: size }}>
          {symbol?.slice(0, 1).toUpperCase() || "?"}
        </Txt>
      )}
    </View>
  );
});
