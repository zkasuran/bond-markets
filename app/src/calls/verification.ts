import { queryOptions, useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import type { SessionSigner } from "../bridge/session";
import type { CallAnchor } from "../model/call";
import { useBond } from "../state/store";
import { CallPendingError, verifyCall } from "./client";
import { callHash } from "./payload";

export function callVerificationOptions(anchor: CallAnchor, signer: SessionSigner | null) {
  const gateway = bondGatewayBaseUrl();
  return queryOptions({
    queryKey: ["call-verification", gateway, signer?.did ?? null, anchor.cluster, anchor.signature, callHash(anchor.call)],
    queryFn: ({ signal }) => verifyCall(anchor, signer, signal, gateway),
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

export function useCallVerification(anchor: CallAnchor) {
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  return useQuery(callVerificationOptions(anchor, did && secretKey ? { did, secretKey } : null));
}
