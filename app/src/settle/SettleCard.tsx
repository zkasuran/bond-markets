import { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { getLocales } from "expo-localization";
import { Button } from "../components/ui/Button";
import { Txt } from "../components/ui/Text";
import type { BondNode } from "../model/node";
import { assertExpectedTransfer } from "../solana/confirm";
import { useWallet } from "../solana/store";
import { transactionClusterLabel, type TransactionCluster } from "../solana/transaction-network";
import { fromBaseUnits } from "../solana/usdc-amount";
import { useBond } from "../state/store";
import { useTokens } from "../theme";
import { OfflineError, requireConnection } from "../utils/offline";
import { PayField, RateNote } from "./fields";
import { currencyDigits, quotedUsdc, type FiatAmount } from "./fiat";
import { billMemo, installment, settleProgress, type BillShare } from "./ledger";

function ShareLine({ share, request, fiat, mine, cluster }: {
  share: BillShare; request: BondNode; fiat: FiatAmount; mine: boolean; cluster: TransactionCluster;
}) {
  const { c, space } = useTokens();
  const networkLabel = transactionClusterLabel(cluster);
  const covered = share.did === request.author.did;
  const paid = share.paidMinor === share.minor;
  // Signed room receipts are available offline. A chain check can promote them to paid.
  const check = useQuery({
    queryKey: ["bill-transfers", request.sig?.sig, share.receipts.map((r) => r.sig?.sig)],
    enabled: false,
    staleTime: Infinity,
    retry: false,
    networkMode: "always",
    queryFn: async ({ signal }) => {
      requireConnection();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getConnection }: typeof import("../solana/config") = require("../solana/config");
      const connection = getConnection(cluster);
      const deadline = Date.now() + 30_000;
      for (const receipt of share.receipts) {
        if (signal.aborted || Date.now() >= deadline) throw new Error("Try checking these receipts again.");
        const p = receipt.payload;
        await assertExpectedTransfer(connection, p.signature!, "confirmed", {
          amount: p.amount, mint: p.mint, from: p.from, to: p.to, memo: billMemo(request, share.did),
        }, deadline);
      }
      return true;
    },
  });
  let status = "Due";
  if (covered) status = "Covered by requester";
  else if (paid) status = check.data ? `Paid on ${networkLabel}` : "Reported paid";
  else if (share.paidMinor) status = `${fromBaseUnits(share.paidMinor, currencyDigits(fiat.currency))} ${fiat.currency} ${check.data ? "confirmed" : "reported"}`;
  return (
    <View style={{ gap: 2, borderTopWidth: 1, borderColor: c.border, paddingVertical: space[2] }}>
      <Txt variant="callout">{mine ? "You" : share.displayName}: {share.amount} {fiat.currency}</Txt>
      <Txt variant="caption" color={check.data && paid ? c.verified : c.textMuted}>{fromBaseUnits(share.base)} USDC · {status}</Txt>
      {share.receipts.length > 0 && !check.data ? <View style={{ alignItems: "flex-start" }}>
        <Button title={`Check on ${networkLabel}`} variant="ghost" loading={check.isFetching} onPress={() => void check.refetch()} />
        {check.isError ? <Txt variant="caption" color={c.warning} accessibilityLiveRegion="polite">
          {check.error instanceof OfflineError ? check.error.message : "Solana could not verify these receipts. Try checking again."}
        </Txt> : null}
      </View> : null}
    </View>
  );
}

function PayShare({ request, share, fiat, recipient, cluster }: {
  request: BondNode; share: BillShare; fiat: FiatAmount; recipient: string; cluster: TransactionCluster;
}) {
  const { c, space } = useTokens();
  const wallet = useWallet((s) => s.connectedAddress);
  const selectedCluster = useBond((s) => s.transactionCluster);
  const [amount, setAmount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paying = useRef(false);
  const remaining = fromBaseUnits(share.minor - share.paidMinor, currencyDigits(fiat.currency));
  if (selectedCluster !== cluster) return <Txt variant="caption" color={c.warning}>
    Choose {transactionClusterLabel(cluster)} in Settings to pay this bill.
  </Txt>;
  if (!wallet) return <Txt variant="caption" color={c.warning}>Connect a wallet in the Wallet tab to pay your share.</Txt>;
  if (amount === null) return <Button title="Pay my share" onPress={() => setAmount(remaining)} />;
  const value = amount.trim().replace(getLocales()?.[0]?.decimalSeparator || ".", ".");
  let uiAmount = "";
  let inputError = "";
  try {
    uiAmount = fromBaseUnits(installment(share, fiat, value).base);
  } catch (e) {
    inputError = (e as Error).message;
  }
  async function pay() {
    if (!uiAmount || paying.current) return;
    paying.current = true;
    setBusy(true);
    setError("");
    try {
      await useBond.getState().sendPayment(request.roomId, request.id, recipient, uiAmount, undefined, {
        fiat: { ...fiat, amount: value }, settleId: request.id,
      });
      setAmount(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the wallet and try again.");
    } finally {
      paying.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: space[2] }}>
      <PayField label={`Your payment (${fiat.currency})`} value={amount} decimal onChangeText={setAmount} />
      <Txt variant="caption" muted>{remaining} {fiat.currency} remaining at the bill rate.</Txt>
      {cluster === "mainnet-beta" ? <Txt variant="caption" color={c.warning}>This payment moves real USDC on Mainnet.</Txt> : null}
      <Button title={uiAmount ? `Pay ${uiAmount} USDC` : "Pay USDC"} disabled={!uiAmount || busy} loading={busy} onPress={() => void pay()} />
      <Button title="Cancel" variant="ghost" disabled={busy} onPress={() => { setAmount(null); setError(""); }} />
      {inputError || error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>{error || inputError}</Txt> : null}
    </View>
  );
}

export function SettleCard({ request }: { request: BondNode }) {
  const { c, radius, space } = useTokens();
  const self = useBond((s) => s.identity?.did);
  const nodes = useBond((s) => s.nodes[request.roomId]);
  const progress = useMemo(() => settleProgress(request, nodes ?? []), [request, nodes]);
  if (!progress) return <Txt variant="caption" muted>Bill could not be verified.</Txt>;
  const { bill, cluster, shares } = progress;
  const mine = shares.find((s) => s.did === self);
  const owes = mine && mine.did !== request.author.did && mine.paidMinor < mine.minor;
  return (
    <View style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, borderRadius: radius.lg, gap: space[2], padding: space[3] }}>
      <Txt variant="label" color={c.brand}>Split a bill · {transactionClusterLabel(cluster)}</Txt>
      <Txt variant="title" style={{ fontVariant: ["tabular-nums"] }}>{bill.fiat.amount} {bill.fiat.currency}</Txt>
      <Txt variant="mono">{quotedUsdc(bill.fiat)} USDC · {bill.split === "equal" ? "Equal shares" : "Custom shares"}</Txt>
      <RateNote rate={bill.fiat} />
      <Txt variant="mono" selectable muted>To: {bill.recipient}</Txt>
      {shares.map((s) => <ShareLine key={s.did} share={s} request={request} fiat={bill.fiat} mine={s.did === self} cluster={cluster} />)}
      {owes ? <PayShare request={request} share={mine} fiat={bill.fiat} recipient={bill.recipient} cluster={cluster} /> : null}
    </View>
  );
}
