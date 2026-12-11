import { useRef, useState } from "react";
import { View } from "react-native";
import { getLocales } from "expo-localization";
import { CallChoice } from "@/calls/CallChoice";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { DEFAULT_FIAT_PREFERENCE, deviceFiatCurrency, FIAT_CHOICES, type FiatPreference } from "./fiat-currency";

export function FiatCurrencySettings() {
  const selected = useBond((s) => s.fiatCurrency);
  const ready = useBond((s) => s.ready);
  const { c, space } = useTokens();
  const phone = deviceFiatCurrency(getLocales()[0]?.currencyCode);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function choose(currency: FiatPreference) {
    if (saving.current || currency === selected) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    try {
      await useBond.getState().setFiatCurrency(currency);
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading">Fiat currency</Txt>
      <Txt variant="caption" muted>Start new room payments and bills in this currency. You can change it on each payment.</Txt>
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
        {([DEFAULT_FIAT_PREFERENCE, ...FIAT_CHOICES] as const).map((currency) => <CallChoice key={currency}
          label={currency === DEFAULT_FIAT_PREFERENCE ? `Phone currency (${phone})` : currency}
          selected={currency === selected} disabled={!ready || busy} onPress={() => void choose(currency)} />)}
      </View>
      {error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>Could not save the currency. Try again.</Txt> : null}
    </Card>
  );
}
