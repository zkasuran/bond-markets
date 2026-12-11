import { queryOptions, useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import type { SessionSigner } from "../bridge/session";
import { useBond } from "../state/store";
import { createSeekerClient, SeekerOfflineError } from "./client";
import { cachedSeekerKey, cacheSeekerKey } from "./profile";

export const seekerIssuerQuery = (gateway: string) => ["seeker-issuer", gateway] as const;

/** Badges and call submissions share the issuer last fetched from this gateway. */
export function seekerIssuerOptions(gateway: string, signer: SessionSigner | null) {
  return queryOptions({
    queryKey: seekerIssuerQuery(gateway),
    staleTime: 5 * 60_000, retry: false,
    queryFn: async () => {
      if (!signer) throw new SeekerOfflineError();
      try {
        const key = await createSeekerClient(signer, gateway).publicKey();
        await cacheSeekerKey(gateway, key).catch(() => {});
        return key;
      } catch (e) {
        const cached = e instanceof SeekerOfflineError && await cachedSeekerKey(gateway);
        if (cached) return cached;
        throw e;
      }
    },
    networkMode: "always",
  });
}

export function useSeekerKey(enabled: boolean): string | null {
  const gateway = bondGatewayBaseUrl();
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const signer = did && secretKey ? { did, secretKey } : null;
  const query = useQuery({ ...seekerIssuerOptions(gateway, signer), enabled: enabled && !!signer });
  return query.isError ? null : query.data ?? null;
}
