import { useState } from "react";
import { Keyboard, ScrollView, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { isSolanaAddress } from "@/market/reference";
import { useTokens } from "@/theme";

const INVALID_ADDRESS = "Enter a valid Solana wallet address.";

export default function WalletPnlScreen() {
  const { c, space, radius, font } = useTokens();
  const router = useRouter();
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const submit = () => {
    const wallet = input.trim();
    if (!isSolanaAddress(wallet)) {
      setInputError(INVALID_ADDRESS);
      return;
    }
    Keyboard.dismiss();
    setInputError(null);
    router.push({ pathname: "/pnl/[address]", params: { address: wallet } });
  };

  return (
    <Screen edges={["top", "bottom"]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space[4], gap: space[4] }}>
        <Button title="Back" variant="ghost" onPress={() => router.canGoBack() ? router.back() : router.replace("/wallet")}
          style={{ alignSelf: "flex-start", paddingHorizontal: 0 }} />
        <View style={{ gap: space[1] }}>
          <Txt variant="display">Wallet PnL</Txt>
          <Txt variant="body" muted>Look up trading gains and losses on Solana mainnet.</Txt>
        </View>
        <Card style={{ gap: space[3] }}>
          <Txt variant="label" muted>Solana address</Txt>
          <TextInput
            accessibilityLabel="Solana wallet address"
            value={input}
            onChangeText={(text) => { setInput(text); setInputError(null); }}
            onSubmitEditing={submit}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={64}
            returnKeyType="search"
            placeholder="Paste a wallet address"
            placeholderTextColor={c.textFaint}
            style={{ backgroundColor: c.surfaceSunken, borderWidth: 1, borderColor: c.border, borderRadius: radius.md,
              padding: space[3], color: c.text, fontFamily: font.mono, fontSize: 14 }}
          />
          <Button title="Look up wallet" onPress={submit} />
          {inputError ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{inputError}</Txt> : null}
        </Card>
        <PoweredByCoingecko />
      </ScrollView>
    </Screen>
  );
}
