import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { View } from "react-native";
import { bondGatewayBaseUrl } from "../bridge/net";
import { Button } from "../components/ui/Button";
import { Txt } from "../components/ui/Text";
import type { Identity } from "../model/node";
import { approveSigning } from "../protection/signing";
import { loadBinding } from "../solana/binding";
import { useWallet } from "../solana/store";
import { signInForSeeker } from "../solana/wallet";
import { useBond } from "../state/store";
import { useTokens } from "../theme";
import { createSeekerClient } from "./client";
import { saveSeekerProfile } from "./profile";
import { ProfileSeekerBadge } from "./SeekerBadge";
import { seekerIssuerQuery } from "./use-seeker-key";

export function VerifySeeker({ identity, address }: { identity: Identity; address: string }) {
  const { c, space } = useTokens();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function verify() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const { did } = identity;
      const { secretKey } = useBond.getState();
      const requireBoundWallet = () => {
        const wallet = useWallet.getState();
        if (!wallet.authToken || wallet.connectedAddress !== address || wallet.binding?.did !== did ||
            wallet.binding.walletAddress !== address || useBond.getState().identity?.did !== did) {
          throw new Error("Reconnect your bound wallet and try again.");
        }
        return wallet;
      };
      if (!secretKey || (await loadBinding(did))?.walletAddress !== address) throw new Error("Bind this wallet to your identity first.");
      await approveSigning("sign in with your Seeker");
      const gateway = bondGatewayBaseUrl();
      const proof = await createSeekerClient({ did, secretKey }, gateway).verify(address, async (payload) => {
        const result = await signInForSeeker(payload, requireBoundWallet().walletUriBase);
        requireBoundWallet();
        return result;
      });
      requireBoundWallet();
      await saveSeekerProfile(gateway, proof.attestation, proof.publicKey);
      requireBoundWallet();
      queryClient.setQueryData(seekerIssuerQuery(gateway), proof.publicKey);
      useBond.setState((s) => s.identity?.did === did ? { identity: { ...s.identity, seekerAttestation: proof.attestation } } : {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request a new sign-in and try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <View style={{ gap: space[2] }}>
    {identity.seekerAttestation && <ProfileSeekerBadge identity={identity} wallet={address} />}
    <Txt variant="caption" muted>Sign in to check your Seeker Genesis Token on mainnet. Your room sees the badge on your messages and calls.</Txt>
    <Button title="Verify my Seeker" variant="secondary" loading={busy} onPress={verify} />
    {error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>{error}</Txt> : null}
  </View>;
}
