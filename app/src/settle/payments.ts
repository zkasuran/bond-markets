import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction, type Connection } from "@solana/web3.js";
import { requireAuth } from "../protection/gate";
import { approveSigning } from "../protection/signing";
import { getConnection } from "../solana/config";
import { useWallet } from "../solana/store";
import { DEFAULT_TRANSACTION_CLUSTER, isTransactionCluster, usdcMintForCluster, walletChainForCluster, type TransactionCluster } from "../solana/transaction-network";
import { buildUsdcTransfer } from "../solana/usdc";
import { signAndSendTransaction } from "../solana/wallet";
import { paymentWalletMessage } from "../solana/wallet-errors";
import { signNode, verifyNode } from "../identity/sign";
import type { BondNode, Identity } from "../model/node";
import { isType, type PaymentPayload } from "../model/messages";
import { isSettlePayload, type SettlePayload } from "../model/settle";
import { nextLamport } from "../model/thread";
import { confirmSignature, resumeConfirmation, MEMO_PROGRAM, PaymentMismatchError, TransferFailedError, type BlockhashContext } from "../solana/confirm";
import { fromBaseUnits, toBaseUnits, USDC_DECIMALS } from "../solana/usdc-amount";
import { createSignedNode, maxLamport } from "../state/engine";
import type { BondState } from "../state/store";
import type { Storage } from "../store/types";
import { isOffline } from "../utils/network-state";
import { requireConnection } from "../utils/offline";
import { fiatToUsdcBase, isFiatAmount, type FiatAmount } from "./fiat";
import { billMembers, billMemo, installment, settleProgress } from "./ledger";

type GetState = () => BondState;
type Append = (storage: Storage, node: BondNode) => Promise<void>;

export interface FiatPayment {
  fiat: FiatAmount;
  settleId?: string;
}

export async function postBill(get: GetState, append: Append, roomId: string, parentId: string | null, bill: SettlePayload) {
  const { identity, secretKey, storage, nodes, members, transactionCluster } = get();
  if (!identity || !secretKey || !storage || !nodes[roomId]) throw new Error("Open a room before splitting a bill.");
  if (!isSettlePayload(bill) || bill.recipient !== useWallet.getState().connectedAddress) {
    throw new Error("Check the bill amounts and the receiving wallet.");
  }
  if ((bill.cluster ?? DEFAULT_TRANSACTION_CLUSTER) !== transactionCluster) {
    throw new Error("Transaction network changed. Review the bill and try again.");
  }
  const people = new Set(billMembers(members[roomId] ?? [], nodes[roomId]).map((m) => m.did));
  if (bill.shares.some((s) => !people.has(s.did)) || !bill.shares.some((s) => s.did !== identity.did)) {
    throw new Error("Choose another member of this room to split with.");
  }
  await approveSigning("sign this bill request");
  const node = createSignedNode({ roomId, parentId, author: identity, type: "settle", payload: bill,
    lamport: nextLamport(maxLamport(get().nodes[roomId] ?? [])) }, secretKey);
  await append(storage, node);
  return node;
}

function checkPayment(get: GetState, { roomId, parentId, to, details }: PaymentInput, base: bigint, cluster: TransactionCluster) {
  if (!details) return undefined;
  const { fiat, settleId } = details;
  if (!settleId) {
    if (!isFiatAmount(fiat)) throw new Error("Check the amount and refresh the rate.");
    if (base !== fiatToUsdcBase(fiat)) throw new Error("Review the converted amount before sending.");
    return undefined;
  }
  const { nodes, identity } = get();
  const room = nodes[roomId] ?? [];
  const request = room.find((n) => n.id === settleId);
  const progress = request && settleProgress(request, room);
  const share = progress?.shares.find((s) => s.did === identity?.did);
  if (!request || !progress || !share || request.roomId !== roomId || parentId !== settleId || request.author.did === share.did ||
      progress.bill.recipient !== to || progress.bill.fiat.currency !== fiat.currency || progress.bill.fiat.asOf !== fiat.asOf ||
      progress.bill.fiat.rate !== fiat.rate || installment(share, fiat, fiat.amount).base !== base) {
    throw new Error("Review the remaining amount on your bill card.");
  }
  if (progress.cluster !== cluster) throw new Error("Choose the bill's network in Settings before paying.");
  return billMemo(request, share.did);
}

type Submission = BondNode<PaymentPayload & { block: BlockhashContext; signature: string }>;

interface PaymentInput {
  roomId: string;
  parentId: string | null;
  to: string;
  uiAmount: string;
  memo?: string;
  details?: FiatPayment;
}

// A modal can be closed and reopened while MWA is active. Lock outside the component.
const paying = new Set<string>();
// If persisting the wallet result fails, a second tap still retries that write in this session.
const unsaved = new Map<string, Submission>();

async function submitPayment(connection: Connection, get: GetState, identity: Identity, secretKey: Uint8Array,
  input: PaymentInput, cluster: TransactionCluster): Promise<Submission> {
  const { roomId, parentId, to, uiAmount, memo, details } = input;
  const base = toBaseUnits(uiAmount);
  if (base <= 0n) throw new Error("Payment amount must be greater than zero");
  const validate = () => checkPayment(get, input, base, cluster);
  const transferMemo = validate();
  requireConnection();
  const wallet = useWallet.getState();
  if (!wallet.connectedAddress || !wallet.authToken) throw new Error("Connect a Solana wallet in the Wallet tab before sending USDC.");
  if (wallet.connectedAddress === to && (details || cluster === "mainnet-beta")) {
    throw new Error("Choose a recipient other than the paying wallet.");
  }
  // Only the existing protection threshold takes a JS number. Unknown amounts require fresh
  // authorization, so use that path above the precision needed to distinguish micro-USDC.
  const thresholdAmount = base < 2n ** 52n ? Number(fromBaseUnits(base)) : undefined;
  const gate = await requireAuth("spend", { amountUsdc: thresholdAmount });
  if (!gate.ok) {
    if (gate.outcome === "no_pin") throw new Error("Set a PIN in Protection to approve payments");
    if (gate.outcome === "locked_out") throw new Error("Too many attempts. Try again shortly.");
    throw new Error("Payment was not approved. Review it before trying again.");
  }
  const from = new PublicKey(wallet.connectedAddress);
  const mint = usdcMintForCluster(cluster);
  const built = await buildUsdcTransfer(connection, from, new PublicKey(to), uiAmount, { mint: new PublicKey(mint) });
  if (transferMemo) {
    built.transaction.add(new TransactionInstruction({
      programId: new PublicKey(MEMO_PROGRAM),
      keys: [{ pubkey: from, isSigner: true, isWritable: false }],
      data: Buffer.from(transferMemo),
    }));
  }
  if (details?.settleId) validate(); // A receipt may have arrived while the gate was open.
  if (get().transactionCluster !== cluster) throw new Error("Transaction network changed. Review the payment and try again.");
  const latest = useWallet.getState();
  if (latest.connectedAddress !== wallet.connectedAddress || !latest.authToken) {
    throw new Error("Wallet changed. Review the payment with the connected account before sending.");
  }
  const signature = await signAndSendTransaction(built.transaction, {
    authToken: latest.authToken,
    walletUriBase: latest.walletUriBase,
    chain: walletChainForCluster(cluster),
  }).catch((error: unknown) => {
    throw new Error(paymentWalletMessage(error));
  });
  const payload: Submission["payload"] = {
    cluster, mint, decimals: USDC_DECIMALS, asset: "USDC",
    amount: built.amountBaseUnits.toString(), from: wallet.connectedAddress, to, signature, status: "pending", memo,
    block: { blockhash: built.transaction.recentBlockhash!, lastValidBlockHeight: built.lastValidBlockHeight },
    ...(details && { fiat: details.fiat, settleId: details.settleId }),
  };
  const node = createSignedNode({ roomId, parentId, author: identity, type: "payment", payload,
    lamport: nextLamport(maxLamport(get().nodes[roomId] ?? [])) }, secretKey);
  return { ...node, payload };
}

export async function sendRoomPayment(get: GetState, append: Append, roomId: string, parentId: string | null,
  to: string, uiAmount: string, memo?: string, details?: FiatPayment) {
  const { identity, secretKey, storage, transactionCluster } = get();
  if (!identity || !secretKey || !storage) throw new Error("Bond is not ready");
  const key = `bond.payment.${identity.did}.${roomId}.${details?.settleId ?? "direct"}`;
  if (paying.has(key)) throw new Error("A payment is in progress. Wait for the receipt.");
  paying.add(key);
  try {
    let connection: Connection | undefined;
    // Save the signed pending receipt locally before waiting for RPC. After interruption the
    // next tap checks that same signature without prompting MWA for another transfer.
    const saved = await storage.getItem<Submission>(key);
    let submitted = saved ?? unsaved.get(key);
    const recovering = !!submitted;
    if (!saved) {
      if (!submitted) {
        connection = getConnection(transactionCluster);
        submitted = await submitPayment(connection, get, identity, secretKey, { roomId, parentId, to, uiAmount, memo, details }, transactionCluster);
      }
      unsaved.set(key, submitted);
      await storage.setItem(key, submitted);
      unsaved.delete(key);
    }

    if (!submitted || !isType(submitted, "payment") || submitted.roomId !== roomId || submitted.author?.did !== identity.did ||
        verifyNode(submitted) !== "verified" || submitted.payload.status !== "pending" || submitted.payload.settleId !== details?.settleId) {
      throw new Error("Could not verify the saved transfer. Check the wallet history.");
    }
    const { block, ...p } = submitted.payload;
    if (!isTransactionCluster(p.cluster) || p.mint !== usdcMintForCluster(p.cluster) || p.asset !== "USDC" || p.decimals !== USDC_DECIMALS) {
      throw new Error("Could not verify the saved transfer network. Check the wallet history.");
    }
    const request = p.settleId ? get().nodes[roomId]?.find((n) => n.id === p.settleId) : undefined;
    if (p.settleId && !request) throw new Error("Reopen the bill to check the submitted transfer.");
    const expected = p.fiat || p.cluster === "mainnet-beta" ? { amount: p.amount, mint: p.mint, from: p.from, to: p.to,
      memo: request ? billMemo(request, submitted.author.did) : undefined } : undefined;
    // Recovery always uses the network in the signed receipt, even if Settings changed after submission.
    connection ??= getConnection(p.cluster);
    try {
      requireConnection();
      if (recovering) await resumeConfirmation(connection, p.signature, block, expected);
      else await confirmSignature(connection, p.signature, block, "confirmed", { expected });
    } catch (error) {
      if (error instanceof PaymentMismatchError || error instanceof TransferFailedError) {
        await storage.removeItem(key);
        throw error;
      }
      throw new Error(isOffline()
        ? "Transfer submitted. Turn off airplane mode or connect to Wi-Fi then check its receipt."
        : "Transfer submitted. Could not check Solana. Tap again to check its receipt.");
    }
    const confirmed = { ...submitted, payload: { ...p, status: "confirmed" as const } };
    confirmed.sig = signNode(confirmed, secretKey);
    await append(storage, confirmed);
    await storage.removeItem(key);
    if (recovering && (transactionCluster !== p.cluster || to !== p.to || uiAmount !== fromBaseUnits(p.amount) || details?.fiat.amount !== p.fiat?.amount ||
        details?.fiat.currency !== p.fiat?.currency)) throw new Error("Your earlier payment is recorded. Review this new payment before sending.");
    return confirmed;
  } finally {
    paying.delete(key);
  }
}
