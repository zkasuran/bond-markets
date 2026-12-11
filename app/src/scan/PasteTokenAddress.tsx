import { useState } from "react";
import { Keyboard, TextInput, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { isSolanaAddress } from "@/market/reference";
import { useTokens } from "@/theme";

export function PasteTokenAddress({ onCheck }: { onCheck: (address: string) => void }) {
  const { c, font, radius, space } = useTokens();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);

  function check() {
    const address = text.trim();
    if (!isSolanaAddress(address)) {
      setInvalid(true);
      return;
    }
    Keyboard.dismiss();
    onCheck(address);
  }

  return (
    <View style={{ gap: space[2] }}>
      <Txt variant="heading">Or paste a token address</Txt>
      <TextInput
        accessibilityLabel="Solana token address"
        placeholder="Solana token address"
        placeholderTextColor={c.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={256}
        returnKeyType="search"
        value={text}
        onChangeText={(value) => { setText(value); setInvalid(false); }}
        onSubmitEditing={check}
        style={{ minHeight: 48, color: c.text, fontFamily: font.mono, backgroundColor: c.surface,
          paddingHorizontal: space[3], borderRadius: radius.md, borderColor: c.border, borderWidth: 1 }}
      />
      {invalid ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">Paste a valid Solana token address and try again.</Txt> : null}
      <Button title="Check pasted token" variant="secondary" disabled={!text.trim()} onPress={check} />
    </View>
  );
}
