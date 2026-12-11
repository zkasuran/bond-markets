import { useRef, useState } from "react";
import { View } from "react-native";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { callClusterLabel, type CallCluster } from "@/model/call";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { CallChoice } from "./CallChoice";

const CLUSTERS = ["devnet", "mainnet-beta"] as const;

export function CallNetworkSettings() {
  const cluster = useBond((s) => s.callCluster);
  const { c, space } = useTokens();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const select = async (network: CallCluster) => {
    if (saving.current || network === cluster) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    try {
      await useBond.getState().setCallCluster(network);
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <Card style={{ gap: space[2], marginTop: space[3] }}>
      <Txt variant="callout">Call network</Txt>
      <View style={{ flexDirection: "row", gap: space[2] }}>
        {CLUSTERS.map((network) => <CallChoice key={network} label={callClusterLabel(network)} selected={cluster === network}
          disabled={busy} onPress={() => void select(network)} />)}
      </View>
      <Txt variant="caption" muted>Calls use the selected network for the Solana memo. Mainnet uses real SOL for the network fee.</Txt>
      {error ? <Txt variant="caption" color={c.tampered}>Could not save the call network. Tap to try again.</Txt> : null}
    </Card>
  );
}
