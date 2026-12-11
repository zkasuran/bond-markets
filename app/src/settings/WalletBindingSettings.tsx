import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { useWallet } from "@/solana/store";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";

export function WalletBindingSettings() {
  const { c, space } = useTokens();
  const did = useBond((s) => s.identity?.did);
  const binding = useWallet((s) => s.binding?.did === did ? s.binding : null);
  const available = useWallet((s) => s.available);
  const busy = useWallet((s) => s.connecting);
  const error = useWallet((s) => s.error);
  const load = useWallet((s) => s.loadStoredBinding);
  const bind = useWallet((s) => s.bindIdentity);
  const clearError = useWallet((s) => s.clearError);
  const [loadedDid, setLoadedDid] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const ready = !!did && loadedDid === did;

  useEffect(() => {
    if (!did) return;
    let active = true;
    void load(did).then(() => { if (active) setLoadedDid(did); });
    return () => { active = false; };
  }, [did, load]);

  async function chooseWallet(chooseNewWallet: boolean) {
    if (!did || !ready || !available || busy) return;
    const result = await bind(did, { chooseNewWallet });
    if (result) setConfirming(false);
  }

  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading">Bound wallet</Txt>
      <Txt variant="mono" selectable color={binding ? c.verified : c.textMuted}>
        {ready ? binding?.walletAddress ?? "No wallet bound" : "Checking wallet binding…"}
      </Txt>
      <Txt variant="caption" muted>Binding proves which wallet belongs to your Bond identity. It takes a signature and sends no transaction.</Txt>
      {available ? confirming ? <View style={{ gap: space[2] }}>
        <Txt variant="callout" accessibilityLiveRegion="polite">Choose a new wallet account</Txt>
        <Txt variant="caption" muted>Select the account in your wallet and sign the binding. Your Bond identity and old receipts stay the same.</Txt>
        <Button title="Choose new wallet" loading={busy} onPress={() => void chooseWallet(true)} />
        <Button title="Cancel rebind" variant="ghost" disabled={busy} onPress={() => { clearError(); setConfirming(false); }} />
      </View> : binding ? <Button title="Rebind wallet" variant="secondary" disabled={!ready || busy}
        onPress={() => { clearError(); setConfirming(true); }} /> : <Button title="Bind wallet" variant="secondary" disabled={!ready}
        loading={busy} onPress={() => void chooseWallet(false)} /> : <Txt variant="caption" muted>
        Open Bond on Android with a Mobile Wallet Adapter wallet to bind an account.
      </Txt>}
      {error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>{error}</Txt> : null}
    </Card>
  );
}
