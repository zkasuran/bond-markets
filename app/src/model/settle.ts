import { didToPublicKey } from "../identity/keys";
import { isSolanaAddress } from "../market/reference";
import { fromBaseUnits } from "../solana/usdc-amount";
import { isTransactionCluster, type TransactionCluster } from "../solana/transaction-network";
import { currencyDigits, fiatMinorUnits, fiatToUsdcBase, isFiatAmount, roundedRatio, type FiatAmount } from "../settle/fiat";

export const MAX_BILL_MEMBERS = 32;

export interface BillMember {
  did: string;
  displayName: string;
}

export interface SettlePayload {
  fiat: FiatAmount;
  recipient: string;
  /** Bills created before transaction settings used Devnet. */
  cluster?: TransactionCluster;
  split: "equal" | "custom";
  /** Fiat amount due from each DID, including the requester's own portion if selected. */
  shares: (BillMember & { amount: string })[];
}

export function createBill(fiat: FiatAmount, recipient: string, members: BillMember[], custom?: string[], cluster?: TransactionCluster): SettlePayload {
  if (!isFiatAmount(fiat)) throw new Error("Check the total and refresh the rate.");
  if (!isSolanaAddress(recipient)) throw new Error("Connect a wallet to receive the payments.");
  if (!members.length || members.length > MAX_BILL_MEMBERS || (custom && custom.length !== members.length)) {
    throw new Error(`Choose between 1 and ${MAX_BILL_MEMBERS} members.`);
  }
  const digits = currencyDigits(fiat.currency);
  const total = fiatMinorUnits(fiat.amount, digits);
  const n = BigInt(members.length);
  const seen = new Set<string>();
  let sum = 0n;
  const shares = members.map(({ did, displayName }, index) => {
    if (typeof did !== "string" || did.length > 64 || seen.has(did) || typeof displayName !== "string" ||
        !displayName.trim() || displayName.length > 128) throw new Error("Choose distinct room members.");
    didToPublicKey(did);
    seen.add(did);
    const minor = custom ? fiatMinorUnits(custom[index], digits) : total / n + (BigInt(index) < total % n ? 1n : 0n);
    if (!minor) throw new Error("The bill is too small for this many members.");
    sum += minor;
    return { did, displayName, amount: fromBaseUnits(minor, digits) };
  });
  if (sum !== total) throw new Error("The custom shares must add up to the bill total.");
  const bill: SettlePayload = { recipient, fiat, ...(cluster !== undefined && { cluster }), split: custom ? "custom" : "equal", shares };
  billBalances(bill);
  return bill;
}

export function isSettlePayload(value: unknown): value is SettlePayload {
  if (!value || typeof value !== "object") return false;
  const bill = value as SettlePayload;
  if (!Array.isArray(bill.shares) || bill.shares.length > MAX_BILL_MEMBERS ||
      (bill.cluster !== undefined && !isTransactionCluster(bill.cluster)) ||
      (bill.split !== "equal" && bill.split !== "custom")) return false;
  try {
    const expected = createBill(bill.fiat, bill.recipient, bill.shares,
      bill.split === "custom" ? bill.shares.map((s) => s.amount) : undefined);
    return bill.shares.every((s, i) => s.amount === expected.shares[i].amount);
  } catch {
    return false;
  }
}

/** Round cumulative allocations so even the final micro-USDC belongs to exactly one share. */
export function billBalances(bill: SettlePayload) {
  const digits = currencyDigits(bill.fiat.currency);
  const totalMinor = fiatMinorUnits(bill.fiat.amount, digits);
  const totalBase = fiatToUsdcBase(bill.fiat);
  let cumulative = 0n;
  let allocated = 0n;
  return bill.shares.map((share) => {
    const minor = fiatMinorUnits(share.amount, digits);
    cumulative += minor;
    const throughShare = roundedRatio(totalBase * cumulative, totalMinor);
    const base = throughShare - allocated;
    if (base < 1n) throw new Error("Each share must be at least one USDC base unit.");
    allocated = throughShare;
    return { ...share, minor, base };
  });
}
