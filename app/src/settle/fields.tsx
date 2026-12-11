import { Pressable, TextInput, View } from "react-native";
import { Txt } from "../components/ui/Text";
import { PoweredByCoingecko } from "../market/PoweredByCoingecko";
import { touchTarget, useTokens } from "../theme";
import type { FiatRate } from "./fiat";

export function RateNote({ rate }: { rate: FiatRate }) {
  return (
    <View style={{ gap: 2 }}>
      <Txt variant="mono" style={{ fontVariant: ["tabular-nums"] }}>1 USDC = {rate.rate} {rate.currency}</Txt>
      <Txt variant="caption" faint>Rate at {rate.asOf.slice(0, 19).replace("T", " ")} UTC</Txt>
      <PoweredByCoingecko />
    </View>
  );
}

export function Choice({ title, selected, onPress }: { title: string; selected: boolean; onPress: () => void }) {
  const { c, radius, space } = useTokens();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ selected }}
      style={{ ...touchTarget, justifyContent: "center", alignItems: "center", paddingHorizontal: space[3], paddingVertical: space[2], borderRadius: radius.pill,
        backgroundColor: selected ? c.brandSoft : c.surfaceAlt, borderWidth: 1, borderColor: selected ? c.brand : c.border }}>
      <Txt variant="caption" color={selected ? c.brand : c.text}>{title}</Txt>
    </Pressable>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  decimal?: boolean;
  placeholder?: string;
  testID?: string;
}

export function PayField({ label, value, onChangeText, decimal, placeholder, testID }: FieldProps) {
  const { c, space, radius, font } = useTokens();
  return (
    <View style={{ gap: space[1] }}>
      <Txt variant="label" faint>{label}</Txt>
      <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChangeText}
        placeholder={placeholder} placeholderTextColor={c.textFaint} keyboardType={decimal ? "decimal-pad" : "default"}
        maxLength={decimal ? 32 : 256} autoCapitalize="none" autoCorrect={false}
        style={{ ...touchTarget, backgroundColor: c.surfaceAlt, borderWidth: 1, borderColor: c.border, borderRadius: radius.md,
          paddingVertical: space[2], paddingHorizontal: space[3], color: c.text, fontFamily: font.mono, fontSize: 15 }} />
    </View>
  );
}
