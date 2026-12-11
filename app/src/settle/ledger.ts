import { base58 } from "@scure/base";
import { verifyNode } from "../identity/sign";
import { isSolanaAddress } from "../market/reference";
import { isType, type TypedNode } from "../model/messages";
import type { BondNode, Identity } from "../model/node";
import { billBalances, type BillMember } from "../model/settle";
import { compareNodes } from "../model/thread";
import { DEFAULT_TRANSACTION_CLUSTER, usdcMintForCluster } from "../solana/transaction-network";
import { USDC_DECIMALS } from "../solana/usdc-amount";
import { currencyDigits, fiatMinorUnits, roundedRatio, type FiatAmount } from "./fiat";

export interface BillShare extends BillMember {
  amount: string;
  minor: bigint;
  base: bigint;
  paidMinor: bigint;
  paidBase: bigint;
  receipts: TypedNode<"payment">[];
}

/** The request signature commits to the recipient, quote, shares, room and node id. */
export function billMemo(request: BondNode, payerDid: string): string {
  if (!request.sig) throw new Error("A bill must be signed before it can be paid.");
  return `bond:settle:v1:${request.sig.sig}:${payerDid}`;
}

export function billMembers(members: readonly Identity[], nodes: readonly BondNode[]): BillMember[] {
  const byDid = new Map<string, BillMember>();
  function add(author: Identity) {
    if (author?.kind === "human" && typeof author.did === "string" && author.did.startsWith("did:key:") &&
        typeof author.displayName === "string" && author.displayName.trim() && author.displayName.length <= 128 && !byDid.has(author.did)) {
      byDid.set(author.did, { did: author.did, displayName: author.displayName });
    }
  }
  members.forEach(add);
  // Remote membership can arrive as a signed message before it appears in the local roster.
  for (const node of nodes) {
    if (node.author?.kind === "human" && !byDid.has(node.author.did) && verifyNode(node) === "verified") add(node.author);
  }
  return [...byDid.values()];
}

/** The last installment takes whatever rounding remains, even after several partial payments. */
export function installment(share: BillShare, fiat: FiatAmount, amount: string) {
  const minor = fiatMinorUnits(amount, currencyDigits(fiat.currency));
  const throughPayment = share.paidMinor + minor;
  if (throughPayment > share.minor) throw new Error("The payment exceeds your remaining share.");
  const base = roundedRatio(share.base * throughPayment, share.minor) - share.paidBase;
  if (base < 1n || (throughPayment < share.minor && share.paidBase + base === share.base)) {
    throw new Error("Pay the remaining share in one transfer.");
  }
  return { minor, base };
}

function isTransactionSignature(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 64 || value.length > 88) return false;
  try {
    return base58.decode(value).length === 64;
  } catch {
    return false;
  }
}

/** Replay only signed payment reports for this bill. Chain verification is separate. */
export function settleProgress(request: BondNode, roomNodes: readonly BondNode[]) {
  if (!isType(request, "settle") || request.author?.kind !== "human" || verifyNode(request) !== "verified") return null;
  const bill = request.payload;
  const cluster = bill.cluster ?? DEFAULT_TRANSACTION_CLUSTER;
  const mint = usdcMintForCluster(cluster);
  const shares: BillShare[] = billBalances(bill).map((s) => ({ ...s, paidMinor: 0n, paidBase: 0n, receipts: [] }));
  const members = new Map(shares.map((s) => [s.did, s]));
  const seen = new Set<string>();
  const payments = roomNodes.filter((n) => n.type === "payment" && n.parentId === request.id && n.roomId === request.roomId);
  for (const node of payments.sort(compareNodes)) {
    if (!isType(node, "payment") || node.author?.kind !== "human" || node.author.did === request.author.did) continue;
    const share = members.get(node.author.did);
    const p = node.payload;
    const fiat = p.fiat;
    if (!share || p.settleId !== request.id || p.status !== "confirmed" || p.cluster !== cluster ||
        p.to !== bill.recipient || p.from === p.to || !isSolanaAddress(p.from) || p.mint !== mint ||
        p.decimals !== USDC_DECIMALS || p.asset !== "USDC" || !isTransactionSignature(p.signature) || seen.has(p.signature) ||
        !fiat || fiat.currency !== bill.fiat.currency || fiat.rate !== bill.fiat.rate || fiat.asOf !== bill.fiat.asOf ||
        verifyNode(node) !== "verified") continue;
    try {
      const { minor, base } = installment(share, bill.fiat, fiat.amount);
      if (p.amount !== base.toString()) continue;
      share.paidMinor += minor;
      share.paidBase += base;
      share.receipts.push(node);
      seen.add(p.signature);
    } catch {
      // An overpayment or malformed installment cannot change a member's balance.
    }
  }
  return { bill, cluster, shares };
}
