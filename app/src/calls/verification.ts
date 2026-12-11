import { queryOptions, useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import type { SessionSigner } from "../bridge/session";
import type { CallAnchor } from "../model/call";
import type { SeekerAttestation } from "../seeker/attestation";
import { seekerIssuerOptions } from "../seeker/use-seeker-key";
import { useBond } from "../state/store";
import { CallPendingError, verifyCall } from "./client";
import { callHash } from "./payload";

export function callVerificationOptions(anchor: CallAnchor, signer: SessionSigner | null, profileProof?: SeekerAttestation) {
  const gateway = bondGatewayBaseUrl();
  const proof = profileProof?.did === anchor.call.did && profileProof.wallet === anchor.call.caller &&
    typeof profileProof.sig === "string" && profileProof.sig.length === 86 ? profileProof : undefined;
  return queryOptions({
    queryKey: ["call-verification", gateway, signer?.did ?? null, anchor.cluster, anchor.signature, callHash(anchor.call), proof?.sig ?? null],
    queryFn: async ({ signal, client }) => {
      const key = proof && await client.fetchQuery(seekerIssuerOptions(gateway, signer)).catch(() => null);
      return verifyCall(anchor, signer, signal, gateway, key && proof ? { publicKey: key, attestation: proof } : undefined);
    },
    enabled: !!signer,
    networkMode: "always",
    staleTime: Infinity,
    retryOnMount: false,
    // The sender waits for finality or an open candle. Peers can recheck on demand.
    retry: (count, error) => signer?.did === anchor.call.did && count < 6 && error instanceof CallPendingError && error.retryAfterMs > 0,
    retryDelay: (count, error) => error instanceof CallPendingError
      ? Math.max(error.retryAfterMs, Math.min(30_000, error.retryAfterMs * 2 ** count)) : 0,
  });
}

export function useCallVerification(anchor: CallAnchor, authorProof?: SeekerAttestation) {
  const identity = useBond((s) => s.identity);
  const secretKey = useBond((s) => s.secretKey);
  const proof = identity?.did === anchor.call.did ? identity.seekerAttestation ?? authorProof : authorProof;
  return useQuery(callVerificationOptions(anchor, identity && secretKey ? { did: identity.did, secretKey } : null, proof));
}
