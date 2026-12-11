import { useQuery } from "@tanstack/react-query";
import { bondGatewayBaseUrl } from "@/bridge/net";
import { invalidateSession, sessionToken } from "@/bridge/session";
import { loadBinding } from "@/solana/binding";
import { useBond } from "@/state/store";
import { readSkrHolders } from "./invite-api";

const REFRESH_MS = 30_000;

export function useSkrHolders(roomId: string | undefined, focused: boolean) {
  const did = useBond((s) => s.identity?.did);
  const secretKey = useBond((s) => s.secretKey);
  const baseUrl = bondGatewayBaseUrl();
  return useQuery({
    queryKey: ["room-skr-holders", baseUrl, roomId, did],
    enabled: Boolean(focused && roomId && did && secretKey),
    refetchInterval: focused ? REFRESH_MS : false,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!roomId || !did || !secretKey) throw new Error("Wait for your device identity and try again.");
      const binding = await loadBinding(did).catch(() => null);
      return readSkrHolders({
        baseUrl,
        getToken: (opts) => {
          if (opts?.refresh) invalidateSession();
          return sessionToken(baseUrl, { did, secretKey });
        },
      }, roomId, binding, signal);
    },
  });
}
