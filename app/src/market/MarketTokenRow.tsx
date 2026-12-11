import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useEffect, useRef, type ReactNode } from "react";
import { Keyboard, Pressable, StyleSheet, View, type DimensionValue } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Txt, type TextVariant } from "@/components/ui/Text";
import { useLargeText } from "@/hooks/use-large-text";
import { radius, space, useTokens } from "@/theme";
import { duration, ease } from "@/theme/motion";
import { ellipsify } from "@/utils/ellipsify";
import { formatMarketTime, formatPriceUsd, formatSignedPercent } from "./format";
import { MarketAsOf } from "./MarketAsOf";

export interface MarketRowToken {
  address: string;
  symbol?: string | null;
  name?: string | null;
  poolName?: string | null;
  priceUsd?: string | null;
  change24hPct?: string | null;
  asOf?: string;
}

interface RowAction {
  icon: "star" | "star-outline" | "close";
  label: string;
  onPress: () => void;
}

const styles = StyleSheet.create({
  frame: { flexDirection: "row", minHeight: space[10], borderBottomWidth: 1 },
  body: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space[2], paddingVertical: space[2] },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  identity: { flex: 1, minWidth: 0 },
  quote: { alignItems: "flex-end", maxWidth: "55%", paddingHorizontal: space[1] },
  action: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  actionPlaceholder: { width: space[3], height: space[3], borderRadius: radius.pill },
  flash: { borderRadius: radius.sm },
  text: { includeFontPadding: false },
  number: { includeFontPadding: false, fontVariant: ["tabular-nums"] },
  sizingText: { includeFontPadding: false, opacity: 0 },
});

export function marketTokenLabel(token: MarketRowToken): string {
  return token.symbol?.trim() || token.name?.trim() || ellipsify(token.address, 5);
}

function RowColumns({ identity, quote, stacked }: { identity: ReactNode; quote?: ReactNode; stacked: boolean }) {
  return (
    <>
      <View style={stacked ? undefined : styles.identity}>{identity}</View>
      {quote ? <View style={stacked ? undefined : styles.quote}>{quote}</View> : null}
    </>
  );
}

function SkeletonLine({ variant, width }: { variant: TextVariant; width: DimensionValue }) {
  const { c } = useTokens();
  return (
    <View style={{ width, justifyContent: "center" }}>
      <Txt variant={variant} style={styles.sizingText}>0</Txt>
      <View style={{ position: "absolute", width: "100%", height: space[2], borderRadius: radius.pill, backgroundColor: c.borderStrong }} />
    </View>
  );
}

export function MarketTokenSkeleton({ announce, reservePriceTime }: { announce: boolean; reservePriceTime?: boolean }) {
  const { c } = useTokens();
  const largeText = useLargeText();
  return (
    <View
      accessible={announce}
      accessibilityLabel={announce ? "Loading market quotes" : undefined}
      accessibilityState={announce ? { busy: true } : undefined}
      importantForAccessibility={announce ? "yes" : "no-hide-descendants"}
      pointerEvents="none"
      style={[styles.frame, { borderBottomColor: c.border }]}
    >
      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.body, largeText && styles.stacked]}>
        <RowColumns stacked={largeText}
          identity={<><SkeletonLine variant="callout" width="38%" /><SkeletonLine variant="caption" width="66%" /></>}
          quote={<>
            <SkeletonLine variant="mono" width={64} />
            {reservePriceTime ? <SkeletonLine variant="caption" width={116} /> : null}
            <SkeletonLine variant="caption" width={40} />
          </>}
        />
      </View>
      <View style={styles.action}><View style={[styles.actionPlaceholder, { backgroundColor: c.borderStrong }]} /></View>
      <View style={styles.action}><View style={[styles.actionPlaceholder, { backgroundColor: c.borderStrong }]} /></View>
    </View>
  );
}

function PriceFlash({ price, reducedMotion }: { price: number | null; reducedMotion: boolean }) {
  const { c } = useTokens();
  const previous = useRef(price);
  const pulse = useSharedValue(0);
  const rise = c.verifiedSoft;
  const fall = c.tamperedSoft;
  const flash = useAnimatedStyle(() => {
    const progress = pulse.get();
    return { opacity: Math.abs(progress), backgroundColor: progress < 0 ? fall : rise };
  });

  useEffect(() => {
    const last = previous.current;
    previous.current = price;
    if (reducedMotion || price === null) {
      pulse.set(0);
    } else if (last !== null && price !== last) {
      pulse.set(price > last ? 1 : -1);
      // The live accessibility preference above also covers changes made after app launch.
      pulse.set(withTiming(0, { duration: duration.slow, easing: ease.out, reduceMotion: ReduceMotion.Never }));
    }
  }, [price, pulse, reducedMotion]);

  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flash, flash]} />;
}

export function MarketTokenRow({ token, cachedAsOf, onShare, action, reducedMotion = true }: {
  token: MarketRowToken;
  cachedAsOf?: string;
  onShare: (token: MarketRowToken) => void;
  action: RowAction;
  reducedMotion?: boolean;
}) {
  const { c } = useTokens();
  const router = useRouter();
  const largeText = useLargeText();
  const label = marketTokenLabel(token);
  const detail = token.poolName || (token.name && token.name !== label ? token.name : ellipsify(token.address, 5));
  const change = Number(token.change24hPct ?? 0);
  const changeColor = change > 0 ? c.verified : change < 0 ? c.tampered : c.textMuted;
  const changeText = token.change24hPct == null ? undefined : `${formatSignedPercent(token.change24hPct)} 24h`;
  const priceText = token.priceUsd === undefined ? undefined : formatPriceUsd(token.priceUsd);
  const priceTime = token.asOf ? formatMarketTime(token.asOf) : undefined;
  const timeDescription = cachedAsOf ? `Cached as of ${formatMarketTime(cachedAsOf)}` : priceTime && `price as of ${priceTime}`;
  const quoteDescription = [detail, priceText, timeDescription, changeText].filter(Boolean).join(", ");
  const price = Number(token.priceUsd ?? NaN);

  return (
    <View style={[styles.frame, { borderBottomColor: c.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${label}`}
        accessibilityValue={{ text: quoteDescription }}
        onPress={() => router.push({ pathname: "/token/[address]", params: { address: token.address } })}
        style={[styles.body, largeText && styles.stacked]}
      >
        <RowColumns stacked={largeText}
          identity={<>
            <Txt variant="callout" numberOfLines={largeText ? undefined : 1} style={styles.text}>{label}</Txt>
            <Txt variant="caption" muted numberOfLines={largeText ? undefined : 1} style={styles.text}>{detail}</Txt>
          </>}
          quote={priceText ? <>
            <PriceFlash key={token.address} price={Number.isFinite(price) ? price : null} reducedMotion={reducedMotion} />
            <Txt variant="mono" numberOfLines={largeText ? undefined : 1} adjustsFontSizeToFit={!largeText} style={styles.number}>{priceText}</Txt>
            {cachedAsOf ? <MarketAsOf asOf={cachedAsOf} cached />
              : priceTime ? <Txt variant="caption" muted numberOfLines={largeText ? undefined : 1} adjustsFontSizeToFit={!largeText} style={styles.number}>{priceTime}</Txt> : null}
            {changeText ? (
              <Txt variant="caption" color={changeColor} numberOfLines={largeText ? undefined : 1} adjustsFontSizeToFit={!largeText} style={styles.number}>{changeText}</Txt>
            ) : null}
          </> : null}
        />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} style={styles.action}>
        <Ionicons name={action.icon} size={18} color={action.icon === "star" ? c.brand : c.textMuted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Share ${label}`} onPress={() => {
        Keyboard.dismiss();
        onShare(token);
      }} style={styles.action}>
        <Ionicons name="share-outline" size={18} color={c.textMuted} />
      </Pressable>
    </View>
  );
}
