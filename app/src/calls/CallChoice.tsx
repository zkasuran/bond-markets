import { Pressable } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";

export function CallChoice({ label, selected, onPress, disabled }: {
  label: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { c, space, radius } = useTokens();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexGrow: 1, alignItems: "center", justifyContent: "center", minHeight: 44,
        paddingHorizontal: space[3], paddingVertical: space[2], borderRadius: radius.md,
        borderWidth: 1, borderColor: selected ? c.brand : c.border,
        backgroundColor: selected ? c.brandSoft : c.surfaceAlt, opacity: pressed ? 0.8 : 1,
      })}
    >
      <Txt variant="callout" color={selected ? c.brand : c.text}>{label}</Txt>
    </Pressable>
  );
}
