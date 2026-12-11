import { useEffect, useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { SIGNING_PIN_REQUIRED } from "@/protection/signing";
import { useWallet } from "@/solana/store";
import { useTokens } from "@/theme";
import { StepPanel, type StepActionProps } from "./StepPanel";

export function WalletStep({ did, onNext, busy, error, run }: StepActionProps & { did?: string; onNext: () => void }) {
  const { c, space } = useTokens();
  const available = useWallet((s) => s.available);
  const address = useWallet((s) => s.connectedAddress);
  const token = useWallet((s) => s.authToken);
  const binding = useWallet((s) => s.binding);
  const [restoring, setRestoring] = useState(available && !!did);
  const connected = available && !!address && !!token;
  const bound = connected && !!binding && binding.did === did && binding.walletAddress === address;

  useEffect(() => {
    if (!available || !did) return;
    let current = true;
    void useWallet.getState().loadStoredBinding(did).catch(() => undefined).finally(() => {
      if (current) setRestoring(false);
    });
    return () => { current = false; };
  }, [available, did]);

  function connect() {
    if (!available || !did || restoring) return;
    return run(async () => {
      const wallet = useWallet.getState();
      if (!(await wallet.bindIdentity(did))) {
        const { connectedAddress, error: walletError } = useWallet.getState();
        if (walletError === SIGNING_PIN_REQUIRED) {
          return "Tap Skip wallet and set a PIN in Protection. Then tap Back twice to return here.";
        }
        return connectedAddress
          ? "Wallet binding did not finish. Tap Sign wallet binding to retry or skip this step."
          : "Could not connect. Open your Android wallet and try again.";
      }
    }, "Could not set up your wallet. Try again or skip this step.");
  }

  return (
    <StepPanel
      title="Connect a wallet"
      intro="Approve a connection in your Android wallet. Then sign a message to link it to your device identity. This signature doesn't move funds."
      error={error}
      actions={bound && !restoring ? <Button title="Continue" disabled={busy} onPress={onNext} /> : <>
        <Button title={connected ? "Sign wallet binding" : "Connect wallet"} disabled={!available || !did || restoring}
          loading={busy} onPress={connect} />
        <Button title="Skip wallet" variant="ghost" disabled={busy} onPress={onNext} />
      </>}
    >
      <Card style={{ gap: space[2] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Ionicons name={bound ? "shield-checkmark" : "wallet-outline"} color={bound ? c.verified : c.brand} size={20} />
          <Txt variant="heading" style={{ flex: 1 }}>{bound ? "Wallet bound to your identity" : connected ? "Wallet connected" : "Mobile Wallet Adapter"}</Txt>
        </View>
        {connected ? <Txt variant="mono" selectable>{address}</Txt> : null}
        <Txt variant="caption" muted>
          {bound ? "Your device still signs chat messages. The linked wallet can sign calls and payments."
            : available ? "Use a Seeker wallet or another Android wallet that supports Mobile Wallet Adapter."
              : "You can connect from Wallet on an Android phone. Keep going to start chatting."}
        </Txt>
      </Card>
    </StepPanel>
  );
}
