import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { useMarketSafety, useMarketToken, useMarketWalletPnl } from "@/market/hooks";
import { SafetyReport, TokenQuote } from "@/market/token-detail/TokenDetail";
import { quoteTime, TokenDataBlock, TokenSkeleton } from "@/market/token-detail/TokenDataBlock";
import { loadBinding } from "@/solana/binding";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";

export function CommandPanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { c, radius, space } = useTokens();
  return (
    <Modal transparent onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <Pressable accessible={false} focusable={false} importantForAccessibility="no" style={{ flex: 1 }} onPress={onClose} />
        <SafeAreaView edges={["bottom"]} style={{ maxHeight: "88%", borderTopLeftRadius: radius.xl,
          borderTopRightRadius: radius.xl, backgroundColor: c.surface }}>
          <ScrollView accessibilityViewIsModal keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space[4], gap: space[3] }}>
            <Txt variant="title" accessibilityRole="header">{title}</Txt>
            {children}
            <Button title="Close" variant="ghost" onPress={onClose} />
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

export function TokenCommandReport({ kind, address, roomId, onClose }: {
  kind: "price" | "safety"; address: string; roomId: string; onClose: () => void;
}) {
  const router = useRouter();
  const price = useMarketToken(kind === "price" ? address : null);
  const safety = useMarketSafety(kind === "safety" ? address : null);
  return (
    <CommandPanel title={kind === "price" ? "Token price" : "Token safety"} onClose={onClose}>
      {kind === "price" ? (
        <TokenDataBlock label="Quote" query={price} skeletonHeight={96}>{(data) => <TokenQuote quote={data} />}</TokenDataBlock>
      ) : (
        <>
          <Txt variant="mono" muted selectable>{address}</Txt>
          <TokenDataBlock label="Safety check" query={safety} skeletonHeight={96}>{(data) => <SafetyReport report={data} />}</TokenDataBlock>
        </>
      )}
      <Button title={kind === "price" ? "Show token card" : "Open safety report"} onPress={() => {
        onClose();
        router.push({ pathname: "/token/[address]", params: { address, roomId, section: kind === "safety" ? "safety" : "details" } });
      }} />
    </CommandPanel>
  );
}

export function WalletPnlCommand({ onClose }: { onClose: () => void }) {
  const { c } = useTokens();
  const router = useRouter();
  const did = useBond((s) => s.identity?.did);
  // The room may open before the Wallet tab. Read and verify the device binding on each open.
  const binding = useQuery({ queryKey: ["composer-wallet-binding", did], queryFn: () => did ? loadBinding(did) : null,
    enabled: !!did, gcTime: 0, retry: false });
  const address = binding.isSuccess && !binding.isFetching ? binding.data?.walletAddress : undefined;
  const pnl = useMarketWalletPnl(address);
  return (
    <CommandPanel title="Wallet PnL" onClose={onClose}>
      {binding.isFetching ? <TokenSkeleton label="Checking wallet binding" height={52} /> : address ? (
        <>
          <Txt variant="mono" selectable>{address}</Txt>
          <TokenDataBlock label="Trading PnL" query={pnl} skeletonHeight={76}>{(data) => (
            <>
              {[["Realized", data.totalRealizedPnlUsd], ["Unrealized", data.totalUnrealizedPnlUsd]].map(([label, amount]) => (
                <Txt key={label} variant="mono" color={amount.startsWith("-") ? c.tampered : c.verified} style={{ fontVariant: ["tabular-nums"] }}>
                  {`${label}: ${amount.startsWith("-") ? "" : "+"}${amount} USD`}
                </Txt>
              ))}
              <Txt variant="caption" muted>{`As of ${quoteTime(data.asOf)}`}</Txt>
            </>
          )}</TokenDataBlock>
          <Button title="View wallet report" onPress={() => {
            onClose();
            router.push({ pathname: "/pnl/[address]", params: { address } });
          }} />
        </>
      ) : (
        <>
          <Txt muted>Connect a wallet and bind it to your identity to see your PnL.</Txt>
          <Button title="Open Wallet" onPress={() => { onClose(); router.push("/wallet"); }} />
        </>
      )}
    </CommandPanel>
  );
}
