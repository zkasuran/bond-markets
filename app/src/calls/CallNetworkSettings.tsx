import { useRef, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { TRANSACTION_CLUSTERS, transactionClusterLabel, type TransactionCluster } from "@/solana/transaction-network";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { CallChoice } from "./CallChoice";

export function CallNetworkSettings() {
  const cluster = useBond((s) => s.transactionCluster);
  const legacyCallCluster = useBond((s) => s.callCluster);
  const ready = useBond((s) => s.ready);
  const { c, space } = useTokens();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState(false);

  const save = async (network: TransactionCluster) => {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    try {
      await useBond.getState().setTransactionCluster(network);
      setConfirming(false);
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  function select(network: TransactionCluster) {
    if (!ready || saving.current || (network === cluster && network === legacyCallCluster)) return;
    setError(false);
    if (network === "mainnet-beta") setConfirming(true);
    else void save(network);
  }

  return (
    <Card style={{ gap: space[3] }}>
      <Txt variant="heading">Transaction network</Txt>
      <Txt variant="caption" muted>Choose where call memos and personal USDC payments go. Skill purchases use Devnet.</Txt>
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: space[2] }}>
        {TRANSACTION_CLUSTERS.map((network) => <CallChoice key={network} label={transactionClusterLabel(network)}
          selected={cluster === network} disabled={!ready || busy || confirming} onPress={() => select(network)} />)}
      </View>
      {legacyCallCluster !== cluster ? <Txt variant="caption" muted>
        Calls still use your earlier Mainnet choice. Pick a network here to use it for both.
      </Txt> : null}
      {confirming ? <View style={{ gap: space[2] }}>
        <Txt variant="callout" color={c.warning} accessibilityLiveRegion="polite">Use real funds on Solana Mainnet?</Txt>
        <Txt variant="caption" muted>Mainnet payments move real USDC. Payments and calls use real SOL for fees. Your wallet still asks you to approve each transaction.</Txt>
        <Button title="Use Mainnet" variant="danger" loading={busy} onPress={() => void save("mainnet-beta")} />
        <Button title="Keep Devnet" variant="ghost" disabled={busy} onPress={() => { setConfirming(false); setError(false); }} />
      </View> : null}
      {error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>Could not save the network. Try again.</Txt> : null}
    </Card>
  );
}
