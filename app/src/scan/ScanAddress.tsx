import { useCallback, useEffect, useRef } from "react";
import { View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Button } from "../components/ui/Button";
import { Txt } from "../components/ui/Text";
import { MarketClientError } from "../market/client";
import { useMarketPoolToken, useMarketToken } from "../market/hooks";
import { useTokens } from "../theme";

export function tokenSafetyRoute(address: string) {
  return { pathname: "/token/[address]/safety", params: { address } } as const;
}

function walletRoute(address: string) {
  return { pathname: "/pnl/[address]", params: { address } } as const;
}

export function ScanAddress({ address, kind }: { address: string; kind: "address" | "pool" }) {
  const router = useRouter();
  const { space } = useTokens();
  const opened = useRef(false);
  const token = useMarketToken(kind === "address" ? address : null);
  const pool = useMarketPoolToken(kind === "pool" ? address : null);
  const mint = kind === "pool" ? pool.data?.address : token.data?.token.address;
  const unlisted = kind === "address" && token.error instanceof MarketClientError && token.error.code === "not_found";
  const open = useCallback((href: Href) => {
    if (opened.current) return;
    opened.current = true;
    router.replace(href);
  }, [router]);

  useEffect(() => {
    if (mint) open(tokenSafetyRoute(mint));
    else if (unlisted) open(walletRoute(address));
  }, [mint, unlisted, address, open]);

  const query = kind === "pool" ? pool : token;
  return (
    <View style={{ gap: space[3] }}>
      <Txt variant="heading">{kind === "pool" ? "Finding the pool’s token" : "Checking the Solana address"}</Txt>
      <Txt variant="mono" selectable>{address}</Txt>
      {query.isError || (pool.isSuccess && !pool.data && kind === "pool") ? (
        <>
          <Txt muted>{query.error?.message ?? "No token matched this pool. Check the link and try again."}</Txt>
          <Button title="Retry lookup" onPress={() => void query.refetch()} />
        </>
      ) : null}
      {kind === "address" ? (
        <>
          <Button title="View wallet PnL" variant="secondary" onPress={() => open(walletRoute(address))} />
          <Button title="Check token safety" variant="secondary" onPress={() => open(tokenSafetyRoute(address))} />
        </>
      ) : null}
    </View>
  );
}
