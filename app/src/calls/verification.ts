import { queryOptions, useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import type { SessionSigner } from "../bridge/session";
import type { CallAnchor } from "../model/call";
import type { SeekerAttestation } from "../seeker/attestation";
import { cachedSeekerKey } from "../seeker/profile";
import { useBond } from "../state/store";
import { CallPendingError, verifyCall } from "./client";
import { callHash } from "./payload";

export function callVerificationOptions(anchor: CallAnchor, signer: SessionSigner | null, profileProof?: SeekerAttestation) {
  const gateway = bondGatewayBaseUrl();
  const proof = profileProof?.did === anchor.call.did && profileProof.wallet === anchor.call.caller ? profileProof : undefined;
  return queryOptions({
    queryKey: ["call-verification", gateway, signer?.did ?? null, anchor.cluster, anchor.signature, callHash(anchor.call), proof?.sig ?? null],
    queryFn: async ({ signal }) => {
      const key = proof && await cachedSeekerKey(gateway);
      return verifyCall(anchor, signer, signal, gateway, key && proof ? { publicKey: key, attestation: proof } : undefined);
    },
    enabled: !!signer,
    staleTime: Infinity,
    retryOnMount: false,
    // The sender waits for finality or an open candle. Peers can recheck on demand.
    retry: (count, error) => signer?.did === anchor.call.did && count < 6 && error instanceof CallPendingError && error.retryAfterMs > 0,
    retryDelay: (_, error) => error instanceof CallPendingError ? error.retryAfterMs : 0,
  });
}

export function useCallVerification(anchor: CallAnchor) {
  const identity = useBond((s) => s.identity);
  const secretKey = useBond((s) => s.secretKey);
  return useQuery(callVerificationOptions(anchor, identity && secretKey ? { did: identity.did, secretKey } : null, identity?.seekerAttestation));
}
