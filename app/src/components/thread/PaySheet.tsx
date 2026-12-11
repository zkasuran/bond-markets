import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { getLocales } from "expo-localization";
import Animated, { ReduceMotion, SlideInDown } from "react-native-reanimated";
import { Txt } from "@/components/ui/Text";
import { Button } from "@/components/ui/Button";
import { useMarketFiat } from "@/market/hooks";
import { isSolanaAddress } from "@/market/reference";
import { createBill, type BillMember, type SettlePayload } from "@/model/settle";
import { Choice, PayField, RateNote } from "@/settle/fields";
import { quotedUsdc, type FiatAmount } from "@/settle/fiat";
import { fromBaseUnits, toBaseUnits } from "@/solana/usdc-amount";
import { useTokens } from "@/theme";
import { shortMiddle } from "./receipt";

interface PaySheetProps {
  visible: boolean;
  defaultRecipient: string;
  selfAddress: string | null;
  selfDid?: string;
  members?: BillMember[];
  onSubmit: (toAddress: string, uiAmount: string, memo?: string, fiat?: FiatAmount) => Promise<void>;
  onSplit?: (bill: SettlePayload) => Promise<void>;
  onClose: () => void;
}

export function PaySheet({ visible, defaultRecipient, selfAddress, selfDid, members = [], onSubmit, onSplit, onClose }: PaySheetProps) {
  const { c, space, radius } = useTokens();
  const locale = getLocales()?.[0];
  const phone = locale?.currencyCode?.toUpperCase();
  const phoneCurrency = phone && /^[A-Z]{3}$/.test(phone) ? phone : "USD";
  const [currency, setCurrency] = useState(phoneCurrency);
  const [split, setSplit] = useState(false);
  const [custom, setCustom] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  // The recent counterparty is only a suggestion. A peer's receipt cannot set the destination.
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const rawUsdc = currency === "USDC";
  const query = useMarketFiat(currency, visible && !rawUsdc);
  const rate = query.data?.currency === currency ? query.data : undefined;
  const selected = members.filter((m) => !excluded.includes(m.did));
  const suggestion = defaultRecipient.trim();
  const currencies = [...new Set([phoneCurrency, "INR", "USD", "EUR", "GBP", "JPY", ...(split ? [] : ["USDC"])])];
  const decimal = (text: string) => text.trim().replace(locale?.decimalSeparator || ".", ".");
  const to = recipient.trim();
  const validRecipient = isSolanaAddress(to) && (rawUsdc || to !== selfAddress);

  let uiAmount = "";
  let fiat: FiatAmount | undefined;
  let bill: SettlePayload | undefined;
  let inputError = "";
  if (amount.trim()) {
    try {
      if (rawUsdc) {
        const base = toBaseUnits(decimal(amount));
        if (base <= 0n) throw new Error("Enter an amount greater than zero.");
        uiAmount = fromBaseUnits(base);
      } else if (rate && !rate.stale && !query.isError) {
        fiat = { amount: decimal(amount), currency, rate: rate.rate, asOf: rate.asOf };
        uiAmount = quotedUsdc(fiat);
        if (split) bill = createBill(fiat, selfAddress ?? "", selected, custom ? selected.map((m) => decimal(amounts[m.did] ?? "")) : undefined);
      }
    } catch (e) {
      inputError = (e as Error).message;
    }
  }
  const canSubmit = !!selfAddress && !!uiAmount && !inputError && (split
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
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end" }}>
        <Pressable style={{ flex: 1 }} onPress={close} accessibilityLabel="Close pay sheet" />
        <Animated.View entering={SlideInDown.springify().damping(22).stiffness(200).reduceMotion(ReduceMotion.System)}
          style={{ maxHeight: "92%", backgroundColor: c.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
            borderWidth: 1, borderColor: c.border, paddingHorizontal: space[4], paddingTop: space[3] }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space[3], paddingBottom: space[7] }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexShrink: 1 }}>
                <Txt variant="title">Settle up</Txt>
                <Txt variant="caption" faint>USDC on Solana devnet</Txt>
              </View>
              <Button title="Close" variant="ghost" onPress={close} disabled={busy} />
            </View>
            {onSplit ? <View style={choices}>
              <Choice title="Send money" selected={!split} onPress={() => { setSplit(false); setError(""); }} />
              <Choice title="Split a bill" selected={split} onPress={() => { setSplit(true); setError(""); if (rawUsdc) setCurrency(phoneCurrency); }} />
            </View> : null}
            {!split ? <View style={{ gap: space[1] }}>
              <PayField label="Recipient address" value={recipient} onChangeText={setRecipient} placeholder="Solana address" testID="pay-recipient-input" />
              {to && !validRecipient ? <Txt variant="caption" color={c.warning}>Enter a valid Solana wallet address for the recipient.</Txt> : null}
              {suggestion && to !== suggestion ? <Pressable testID="pay-recipient-suggestion" onPress={() => setRecipient(suggestion)}
                accessibilityRole="button" accessibilityLabel={`Use suggested recipient ${shortMiddle(suggestion)}`} style={{ paddingVertical: space[1] }}>
                <Txt variant="caption" color={c.brand}>Use recent address {shortMiddle(suggestion)}</Txt>
                <Txt variant="caption" faint>Check the recipient before sending.</Txt>
              </Pressable> : null}
            </View> : null}
            <View style={choices}>{currencies.map((code) =>
              <Choice key={code} title={code} selected={currency === code} onPress={() => { setCurrency(code); setError(""); }} />)}</View>
            <PayField label={`${split ? "Bill total" : "Amount"} (${currency})`} value={amount} onChangeText={setAmount} decimal
              placeholder="0" testID="pay-amount-input" />
            {!rawUsdc ? <View style={{ padding: space[3], borderRadius: radius.md, gap: space[1], backgroundColor: c.surfaceAlt }}>
              {uiAmount ? <Txt variant="heading" style={{ fontVariant: ["tabular-nums"] }}>{uiAmount} USDC</Txt> : null}
              {rate ? <RateNote rate={rate} /> : null}
              {query.isError || rate?.stale ? <Txt variant="caption" color={c.warning}>Refresh the rate or choose another currency.</Txt> : null}
              {!rate && !query.isError ? <View accessible accessibilityLabel="Loading USDC rate" style={{ gap: 4 }}>
                <View style={{ height: 12, width: "68%", backgroundColor: c.border, borderRadius: 4 }} />
                <Txt variant="caption" faint>Getting the {currency} rate…</Txt>
              </View> : null}
              <Pressable accessibilityRole="button" onPress={() => void query.refetch()}><Txt variant="caption" color={c.brand}>Refresh rate</Txt></Pressable>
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
            {!selfAddress ? <Txt variant="caption" color={c.warning}>Connect a wallet in the Wallet tab.</Txt> : null}
            {inputError || error ? <Txt accessibilityRole="alert" variant="caption" color={c.tampered}>{error || inputError}</Txt> : null}
            <Button title={split ? "Request split" : "Send USDC"} testID="pay-submit" loading={busy} disabled={!canSubmit || busy} onPress={() => void submit()} />
            <Txt variant="caption" faint>Devnet USDC. No real funds.</Txt>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}
