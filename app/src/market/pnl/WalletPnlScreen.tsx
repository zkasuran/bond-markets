import { useState } from "react";
import { Keyboard, ScrollView, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { MarketClientError } from "@/market/client";
import { useMarketWalletPnl } from "@/market/hooks";
import { PnlAmounts, PnlMovers, pnlTime } from "@/market/pnl/PnlFigures";
import { isSolanaAddress } from "@/market/reference";
import { useTokens } from "@/theme";

const INVALID_ADDRESS = "Enter a valid Solana wallet address.";

export default function WalletPnlScreen() {
  const { address } = useLocalSearchParams<{ address?: string | string[] }>();
  const initialAddress = isSolanaAddress(address) ? address : null;
  return <WalletLookup key={initialAddress ?? "lookup"} address={initialAddress} invalidLink={address !== undefined && !initialAddress} />;
}

function WalletLookup({ address, invalidLink }: { address: string | null; invalidLink: boolean }) {
  const { c, space, radius, font } = useTokens();
  const router = useRouter();
  const [input, setInput] = useState(address ?? "");
  const [searched, setSearched] = useState(address);
  const [inputError, setInputError] = useState(invalidLink ? INVALID_ADDRESS : null);
  const query = useMarketWalletPnl(searched);
  const { data } = query;
  const submit = () => {
    const wallet = input.trim();
    if (!isSolanaAddress(wallet)) {
      setInputError(INVALID_ADDRESS);
      setSearched(null);
      return;
    }
    Keyboard.dismiss();
    setInputError(null);
    if (wallet === searched) void query.refetch();
    else setSearched(wallet);
  };
  const queryError = query.error instanceof MarketClientError && query.error.code === "not_found"
    ? "No PnL data for this address. Check the address or try another wallet."
    : query.error?.message;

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
          <Button title="Look up wallet" onPress={submit} loading={query.isFetching && searched === input.trim()} />
          {inputError ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{inputError}</Txt> : null}
        </Card>
        {query.isFetching && !data ? (
          <Card style={{ gap: space[3] }} accessibilityLabel="Loading wallet PnL" accessibilityState={{ busy: true }}>
            <View style={{ height: 14, width: "50%", backgroundColor: c.surfaceAlt, borderRadius: radius.sm }} />
            <View style={{ height: 24, width: "75%", backgroundColor: c.surfaceAlt, borderRadius: radius.sm }} />
            <View style={{ height: 40, backgroundColor: c.surfaceAlt, borderRadius: radius.sm }} />
          </Card>
        ) : null}
        {queryError ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{queryError}</Txt> : null}
        {query.isPaused ? <Txt variant="caption" muted>Reconnect to look up this wallet.</Txt> : null}
        {data ? (
          <Card style={{ gap: space[3] }}>
            <Txt variant="mono" muted selectable>{data.address}</Txt>
            <Txt variant="caption" muted>{`${data.stale || query.isError ? "Saved data" : "Data as of"} · ${pnlTime(data.asOf)}`}</Txt>
            <PnlAmounts realized={data.totalRealizedPnlUsd} unrealized={data.totalUnrealizedPnlUsd} />
            <PnlMovers data={data} />
          </Card>
        ) : null}
        <PoweredByCoingecko />
      </ScrollView>
    </Screen>
  );
}
