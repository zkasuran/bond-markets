import { View } from "react-native";
import { BondMark } from "@/components/motion/BondMark";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Txt } from "@/components/ui/Text";
import { didToSolanaAddress } from "@/identity/keys";
import { useTokens } from "@/theme";
import { StepPanel } from "./StepPanel";

export function IdentityStep({ did, onNext }: { did?: string; onNext: () => void }) {
  const { c, space } = useTokens();
  // The identity store derives the DID from the device's public key when it loads.
  const address = did ? didToSolanaAddress(did) : undefined;
  return (
    <StepPanel
      title="Your market identity"
      intro="Share prices and calls with receipts in Bond Markets. Your phone signs what you post with its own key."
      header={<View style={{ flexDirection: "row", alignItems: "center", gap: space[4] }}>
        <BondMark size={36} animate delay={150} />
        <Txt variant="label" color={c.brand}>Bond Markets</Txt>
      </View>}
      actions={<Button title="Continue" disabled={!address} onPress={onNext} />}
    >
      <Card glow="brand" style={{ gap: space[4] }}>
        <View style={{ gap: space[1] }}>
          <Txt variant="label" faint>Device identity (did:key)</Txt>
          <Txt variant="mono" selectable>{did ?? "Loading your device identity…"}</Txt>
        </View>
        {address ? <View style={{ gap: space[1] }}>
          <Txt variant="label" faint>Same key on Solana</Txt>
          <Txt variant="mono" color={c.brand} selectable>{address}</Txt>
        </View> : null}
      </Card>
    </StepPanel>
  );
}
