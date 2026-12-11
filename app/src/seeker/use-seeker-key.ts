import { useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "../bridge/net";
import { useBond } from "../state/store";
import { createSeekerClient, SeekerOfflineError } from "./client";
import { cachedSeekerKey, cacheSeekerKey } from "./profile";

export const seekerIssuerQuery = (gateway: string) => ["seeker-issuer", gateway] as const;

/** All visible badges share the issuer key. On an offline phone use the key last fetched from that gateway. */
export function useSeekerKey(enabled: boolean): string | null {
  const gateway = bondGatewayBaseUrl();
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const query = useQuery({
    queryKey: seekerIssuerQuery(gateway), enabled: enabled && !!did && !!secretKey,
    staleTime: 5 * 60_000, retry: false,
    queryFn: async () => {
      if (!did || !secretKey) throw new SeekerOfflineError();
      try {
        const key = await createSeekerClient({ did, secretKey }, gateway).publicKey();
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
  return query.isError ? null : query.data ?? null;
}
