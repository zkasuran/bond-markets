import { memo, useEffect, useState } from "react";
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
  const [cachedUri, setCachedUri] = useState<string | null>(null);
  useEffect(() => {
    if (!imageUrl?.startsWith("https://")) return;
    let current = true;
    // Market metadata identifies a cache entry. Never send a request to the logo host.
    void Image.getCachePathAsync(imageUrl).then((path) => {
      if (current && path?.startsWith("/") && !path.startsWith("//")) setCachedUri(`file://${path}`);
    }).catch(() => {});
    return () => { current = false; };
  }, [imageUrl]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, backgroundColor: c.surfaceAlt, borderRadius: radius.md,
      alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
      {cachedUri ? (
        <Image source={{ uri: cachedUri }} style={{ width: size, height: size }} contentFit="contain"
          cachePolicy="memory-disk" onError={() => setCachedUri(null)} />
      ) : (
        <Txt allowFontScaling={false} variant="heading" color={c.verified} style={{ fontSize: size / 2, lineHeight: size }}>
          {symbol?.slice(0, 1).toUpperCase() || "?"}
        </Txt>
      )}
    </View>
  );
});
