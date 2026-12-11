import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { getLocales } from "expo-localization";
import Animated, { ReduceMotion, SlideInDown } from "react-native-reanimated";
import { Txt } from "@/components/ui/Text";
import { Button } from "@/components/ui/Button";
import { useReduceMotion } from "@/components/motion/MotionPreferences";
import { useMarketFiat } from "@/market/hooks";
import { isSolanaAddress } from "@/market/reference";
import { createBill, type BillMember, type SettlePayload } from "@/model/settle";
import type { TransferRequest } from "@/scan/parse";
import { deviceFiatCurrency } from "@/settings/fiat-currency";
import { Choice, PayField, RateNote } from "@/settle/fields";
import { quotedUsdc, splitCurrencies, type FiatAmount } from "@/settle/fiat";
import { TRANSACTION_CLUSTERS, transactionClusterLabel, usdcMintForCluster } from "@/solana/transaction-network";
import { fromBaseUnits, toBaseUnits } from "@/solana/usdc-amount";
import { WalletConnectButton } from "@/solana/WalletConnectButton";
import { useBond } from "@/state/store";
import { touchTarget, useTokens } from "@/theme";
import { OFFLINE_MESSAGE } from "@/utils/offline";
import { shortMiddle } from "./receipt";

interface PaySheetProps {
  visible: boolean;
  defaultRecipient: string;
  /** A transfer request the user scanned. Its label and message are display-only. */
  request?: TransferRequest;
  initialSplit?: { amount: string; currency: string };
  selfAddress: string | null;
  selfDid?: string;
  members?: BillMember[];
  onSubmit: (toAddress: string, uiAmount: string, memo?: string, fiat?: FiatAmount) => Promise<void>;
  onSplit?: (bill: SettlePayload) => Promise<void>;
  onClose: () => void;
}

export function PaySheet(props: PaySheetProps) {
  // A scanned amount is already denominated in the requested asset. It needs no market quote.
  return props.request ? <PayForm {...props} /> : <RoomPaySheet {...props} />;
}

interface Pricing {
  currency: string;
  setCurrency: (code: string) => void;
  phoneCurrency: string;
  defaultCurrency: string;
  decimalSeparator: string;
  query: ReturnType<typeof useMarketFiat>;
}

function RoomPaySheet(props: PaySheetProps) {
  const locale = getLocales()?.[0];
  const preference = useBond((s) => s.fiatCurrency);
  const phoneCurrency = deviceFiatCurrency(locale?.currencyCode);
  const defaultCurrency = preference === "device" ? phoneCurrency : preference;
  const [override, setCurrency] = useState(props.initialSplit?.currency);
  const currency = override ?? defaultCurrency;
  const query = useMarketFiat(currency, props.visible && currency !== "USDC");
  return <PayForm {...props} pricing={{ currency, setCurrency, phoneCurrency, defaultCurrency, decimalSeparator: locale?.decimalSeparator || ".", query }} />;
}

function PayForm({ visible, defaultRecipient, request, initialSplit, selfAddress, selfDid, members = [], onSubmit, onSplit, onClose, pricing }: PaySheetProps & { pricing?: Pricing }) {
  const { c, space, radius } = useTokens();
  const reduced = useReduceMotion();
  const cluster = useBond((s) => s.transactionCluster);
  const networkLabel = transactionClusterLabel(cluster);
  const [split, setSplit] = useState(!!initialSplit && !!onSplit && !request);
  const [custom, setCustom] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  // Only a deliberate scan prefills the address. A recent room counterparty is a suggestion.
  const [recipient, setRecipient] = useState(request?.recipient ?? "");
  const [amount, setAmount] = useState(request?.amount ?? initialSplit?.amount ?? "");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const currency = pricing?.currency ?? "USDC";
  const rawUsdc = currency === "USDC";
  const requestedCluster = request && TRANSACTION_CLUSTERS.find((network) => request.splToken === usdcMintForCluster(network));
  const unsupported = !!request && requestedCluster !== cluster;
  const unit = request && !requestedCluster ? (request.splToken ? "requested token" : "SOL") : currency;
  const query = pricing?.query;
  const ratePaused = query?.isPaused ?? false;
  const rate = query?.data?.currency === currency ? query.data : undefined;
  const selected = members.filter((m) => !excluded.includes(m.did));
  const suggestion = defaultRecipient.trim();
  const currencies = pricing ? [...splitCurrencies(pricing.phoneCurrency), ...(split ? [] : ["USDC"])] : [];
  const decimal = (text: string) => text.trim().replace(pricing?.decimalSeparator ?? ".", ".");
  const to = recipient.trim();
  const payingSelf = to === selfAddress && (!rawUsdc || cluster === "mainnet-beta");
  const validRecipient = !payingSelf && isSolanaAddress(to);

  let uiAmount = "";
  let fiat: FiatAmount | undefined;
  let bill: SettlePayload | undefined;
  let inputError = "";
  if (amount.trim() && !unsupported) {
    try {
      if (rawUsdc) {
        const base = toBaseUnits(decimal(amount));
        if (base <= 0n) throw new Error("Enter an amount greater than zero.");
        uiAmount = fromBaseUnits(base);
      } else if (rate && !rate.stale && !query?.isError && !ratePaused) {
        fiat = { amount: decimal(amount), currency, rate: rate.rate, asOf: rate.asOf };
        uiAmount = quotedUsdc(fiat);
        if (split) bill = createBill(fiat, selfAddress ?? "", selected,
          custom ? selected.map((m) => decimal(amounts[m.did] ?? "")) : undefined, cluster);
      }
    } catch (e) {
      inputError = (e as Error).message;
    }
  }
  const canSubmit = !!selfAddress && !unsupported && !!uiAmount && !inputError && (split
    ? !!bill && selected.some((m) => m.did !== selfDid)
    : validRecipient);
  const close = () => { if (!submitting.current) onClose(); };
  async function submit() {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (split && bill && onSplit) await onSplit(bill);
      else await onSubmit(to, uiAmount, memo.trim() || undefined, fiat);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record the payment. Try again.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const choices = { flexDirection: "row", flexWrap: "wrap", gap: space[1] } as const;
  return (
    <Modal visible={visible} transparent animationType={reduced ? "none" : "fade"} onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end" }}>
        <Pressable accessible={false} focusable={false} importantForAccessibility="no" style={{ flex: 1 }} onPress={close} />
        <Animated.View accessibilityViewIsModal entering={reduced ? undefined : SlideInDown.springify().damping(22).stiffness(200).reduceMotion(ReduceMotion.System)}
          style={{ maxHeight: "92%", backgroundColor: c.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
            borderWidth: 1, borderColor: c.border, paddingHorizontal: space[4], paddingTop: space[3] }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space[3], paddingBottom: space[7] }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexShrink: 1 }}>
                <Txt variant="title" accessibilityRole="header">{request ? "Payment request" : "Settle up"}</Txt>
                <Txt variant="caption" faint>{request ? "Scanned with Bond Markets" : `USDC on Solana ${networkLabel}`}</Txt>
              </View>
              <Button title="Close" variant="ghost" onPress={close} disabled={busy} />
            </View>
            {request ? (
              <View style={{ gap: space[1] }}>
                {request.label ? <Txt variant="callout">Request label: {request.label}</Txt> : null}
                {request.message ? <Txt variant="body" muted>{request.message}</Txt> : null}
                <Txt variant="caption" muted>{request.splToken ? "Requested mint" : "Requested asset: SOL"}</Txt>
                {request.splToken ? <Txt variant="mono" selectable>{request.splToken}</Txt> : null}
                <Txt variant="caption" color={unsupported ? c.warning : c.textMuted}>
                  {!requestedCluster ? "Ask for a USDC request to pay in Bond." : unsupported
                    ? `Choose ${transactionClusterLabel(requestedCluster)} in Settings to pay this request.`
                    : `Check the recipient and amount before sending ${networkLabel} USDC.`}
                </Txt>
              </View>
            ) : null}
            {pricing && onSplit ? <View style={choices}>
              <Choice title="Send money" selected={!split} onPress={() => { setSplit(false); setError(""); }} />
              <Choice title="Split a bill" selected={split} onPress={() => { setSplit(true); setError(""); if (rawUsdc) pricing.setCurrency(pricing.defaultCurrency); }} />
            </View> : null}
            {!split ? <View style={{ gap: space[1] }}>
              <PayField label="Recipient address" value={recipient} onChangeText={setRecipient} placeholder="Solana address" testID="pay-recipient-input" />
              {to && !validRecipient ? <Txt variant="caption" color={c.warning}>
                {payingSelf ? "Choose a recipient other than the paying wallet." : "Enter a valid Solana wallet address for the recipient."}
              </Txt> : null}
              {suggestion && to !== suggestion ? <Pressable testID="pay-recipient-suggestion" onPress={() => setRecipient(suggestion)}
                accessibilityRole="button" accessibilityLabel={`Use suggested recipient ${shortMiddle(suggestion)}`} style={{ ...touchTarget, justifyContent: "center", paddingVertical: space[1] }}>
                <Txt variant="caption" color={c.brand}>Use recent address {shortMiddle(suggestion)}</Txt>
                <Txt variant="caption" faint>Check the recipient before sending.</Txt>
              </Pressable> : null}
            </View> : null}
            {pricing ? <View style={choices}>{currencies.map((code) =>
              <Choice key={code} title={code} selected={currency === code} onPress={() => { pricing.setCurrency(code); setError(""); }} />)}</View> : null}
            <PayField label={`${split ? "Bill total" : "Amount"} (${unit})`} value={amount} onChangeText={setAmount} decimal
              placeholder="0" testID="pay-amount-input" />
            {!rawUsdc && query ? <View style={{ padding: space[3], borderRadius: radius.md, gap: space[1], backgroundColor: c.surfaceAlt }}>
              {uiAmount ? <Txt variant="heading" style={{ fontVariant: ["tabular-nums"] }}>{uiAmount} USDC</Txt> : null}
              {rate ? <RateNote rate={rate} cached={rate.stale || query.isError || ratePaused} /> : null}
              {query.error || rate?.stale || ratePaused ? <Txt variant="caption" color={c.warning} accessibilityLiveRegion="polite">
                {ratePaused ? OFFLINE_MESSAGE : query.error?.message ?? "Refresh the rate or choose another currency."}
              </Txt> : null}
              {!rate && !query.isError && !ratePaused ? <View accessible accessibilityLabel="Loading USDC rate" style={{ gap: 4 }}>
                <View style={{ height: 12, width: "68%", backgroundColor: c.border, borderRadius: 4 }} />
                <Txt variant="caption" faint>Getting the {currency} rate…</Txt>
              </View> : null}
              <Pressable testID="pay-refresh-rate" accessibilityRole="button" accessibilityLabel="Refresh rate"
                disabled={ratePaused} accessibilityState={{ disabled: ratePaused }}
                style={{ ...touchTarget, justifyContent: "center" }} onPress={() => void query.refetch()}>
                <Txt variant="caption" color={ratePaused ? c.textMuted : c.brand}>Refresh rate</Txt>
              </Pressable>
            </View> : null}
            {split ? <View style={{ gap: space[2] }}>
              <Txt variant="label" faint>Split between</Txt>
              <View style={choices}>{members.map((m) => <Choice key={m.did} title={m.did === selfDid ? "You" : m.displayName}
                selected={!excluded.includes(m.did)} onPress={() => setExcluded((ids) => ids.includes(m.did) ? ids.filter((d) => d !== m.did) : [...ids, m.did])} />)}</View>
              {members.every((m) => m.did === selfDid) ? <Txt variant="caption" muted>Have a friend join this room and post a message to split with them.</Txt> : null}
              <View style={choices}>
                <Choice title="Equal shares" selected={!custom} onPress={() => setCustom(false)} />
                <Choice title="Custom shares" selected={custom} onPress={() => setCustom(true)} />
              </View>
              {custom ? selected.map((m) => <PayField key={m.did} label={`${m.displayName} (${currency})`}
                value={amounts[m.did] ?? ""} decimal onChangeText={(value) => setAmounts((prev) => ({ ...prev, [m.did]: value }))} />)
                : bill?.shares.map((s) => <Txt key={s.did} variant="mono">{s.displayName}: {s.amount} {currency}</Txt>)}
              {selfAddress ? <Txt variant="caption" muted>Members pay {shortMiddle(selfAddress)}.{selected.some((m) => m.did === selfDid) ? " Your own portion is covered." : ""}</Txt> : null}
            </View> : <PayField label="Memo (optional)" value={memo} onChangeText={setMemo} placeholder="What is this for?" />}
            {selfAddress ? <Txt variant="caption" faint>From {shortMiddle(selfAddress)}</Txt>
              : <WalletConnectButton variant="secondary" />}
            {inputError || error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>{error || inputError}</Txt> : null}
            <Button title={unsupported ? `${networkLabel} USDC only` : split ? "Request split" : "Send USDC"}
              testID="pay-submit" loading={busy} disabled={!canSubmit || busy} onPress={() => void submit()} />
            <Txt variant="caption" color={cluster === "mainnet-beta" ? c.warning : c.textMuted}>
              {cluster === "mainnet-beta" ? "Mainnet payments move real USDC and use real SOL for fees." : "Devnet USDC. No real funds."}
            </Txt>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}
