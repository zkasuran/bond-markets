import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { requireAuth } from "../protection/gate";
import { getConnection } from "../solana/config";
import { useWallet } from "../solana/store";
import { buildUsdcTransfer } from "../solana/usdc";
import { signAndSendTransaction } from "../solana/wallet";
import { signNode, verifyNode } from "../identity/sign";
import type { BondNode } from "../model/node";
import { isType, type PaymentPayload } from "../model/messages";
import { isSettlePayload, type SettlePayload } from "../model/settle";
import { nextLamport } from "../model/thread";
import { assertExpectedTransfer, confirmSignature, MEMO_PROGRAM, PaymentMismatchError, TransferFailedError, type BlockhashContext } from "../solana/confirm";
import { fromBaseUnits, toBaseUnits, USDC_DECIMALS, USDC_DEVNET_MINT } from "../solana/usdc-amount";
import { createSignedNode, maxLamport } from "../state/engine";
import type { BondState } from "../state/store";
import type { Storage } from "../store/types";
import { fiatToUsdcBase, isFiatAmount, type FiatAmount } from "./fiat";
import { billMembers, billMemo, installment, settleProgress } from "./ledger";

type GetState = () => BondState;
type Append = (storage: Storage, node: BondNode) => Promise<void>;

export interface FiatPayment {
  fiat: FiatAmount;
  settleId?: string;
}

export async function postBill(get: GetState, append: Append, roomId: string, parentId: string | null, bill: SettlePayload) {
  const { identity, secretKey, storage, nodes, members } = get();
  if (!identity || !secretKey || !storage || !nodes[roomId]) throw new Error("Open a room before splitting a bill.");
  if (!isSettlePayload(bill) || bill.recipient !== useWallet.getState().connectedAddress) {
    throw new Error("Check the bill amounts and the receiving wallet.");
  }
  const people = new Set(billMembers(members[roomId] ?? [], nodes[roomId]).map((m) => m.did));
  if (bill.shares.some((s) => !people.has(s.did)) || !bill.shares.some((s) => s.did !== identity.did)) {
    throw new Error("Choose another member of this room to split with.");
  }
  const node = createSignedNode({ roomId, parentId, author: identity, type: "settle", payload: bill,
    lamport: nextLamport(maxLamport(get().nodes[roomId] ?? [])) }, secretKey);
  await append(storage, node);
  return node;
}

function checkPayment(get: GetState, roomId: string, parentId: string | null, to: string, base: bigint, details: FiatPayment) {
  const { fiat, settleId } = details;
  if (!isFiatAmount(fiat)) throw new Error("Check the amount and refresh the rate.");
  if (!settleId) {
    if (base !== fiatToUsdcBase(fiat)) throw new Error("Review the converted amount before sending.");
    return undefined;
  }
  const { nodes, identity } = get();
  const room = nodes[roomId] ?? [];
  const request = room.find((n) => n.id === settleId);
  const progress = request && settleProgress(request, room);
  const share = progress?.shares.find((s) => s.did === identity?.did);
  if (!request || !progress || !share || parentId !== settleId || request.author.did === share.did ||
      progress.bill.recipient !== to || progress.bill.fiat.currency !== fiat.currency || progress.bill.fiat.asOf !== fiat.asOf ||
      progress.bill.fiat.rate !== fiat.rate || installment(share, fiat, fiat.amount).base !== base) {
    throw new Error("Review the remaining amount on your bill card.");
  }
  return billMemo(request, share.did);
}

interface Submission {
  node: BondNode<PaymentPayload>;
  block: BlockhashContext;
}

// A modal can be closed and reopened while MWA is active. Lock outside the component.
const paying = new Set<string>();

export async function sendRoomPayment(get: GetState, append: Append, roomId: string, parentId: string | null,
  to: string, uiAmount: string, memo?: string, details?: FiatPayment) {
  const { identity, secretKey, storage } = get();
  if (!identity || !secretKey || !storage) throw new Error("Bond is not ready");
  const key = `bond.payment.${identity.did}.${roomId}.${details?.settleId ?? "direct"}`;
  if (paying.has(key)) throw new Error("A payment is in progress. Wait for the receipt.");
  paying.add(key);
  try {
    const connection = getConnection();
    // Save the signed pending receipt locally before waiting for RPC. After interruption the
    // next tap checks that same signature without prompting MWA for another transfer.
    let submitted = await storage.getItem<Submission>(key);
    const recovering = !!submitted;
    if (!submitted) {
      const base = toBaseUnits(uiAmount);
      if (base <= 0n) throw new Error("Payment amount must be greater than zero");
      const validate = () => details && checkPayment(get, roomId, parentId, to, base, details);
      const transferMemo = validate();
      const gate = await requireAuth("spend", { amountUsdc: Number(fromBaseUnits(base)) });
      if (!gate.ok) {
        if (gate.outcome === "no_pin") throw new Error("Set a PIN in Protection to approve payments");
        if (gate.outcome === "locked_out") throw new Error("Too many attempts. Try again shortly.");
        throw new Error("Payment was not authorized");
      }
      const wallet = useWallet.getState();
      if (!wallet.connectedAddress || !wallet.authToken) throw new Error("Connect a wallet before sending USDC");
      if (details && wallet.connectedAddress === to) throw new Error("Choose a recipient other than the paying wallet.");
      const from = new PublicKey(wallet.connectedAddress);
      const built = await buildUsdcTransfer(connection, from, new PublicKey(to), uiAmount);
      if (transferMemo) built.transaction.add(new TransactionInstruction({
        programId: new PublicKey(MEMO_PROGRAM), keys: [{ pubkey: from, isSigner: true, isWritable: false }], data: Buffer.from(transferMemo),
      }));
      validate();
      const signature = await signAndSendTransaction(built.transaction, { authToken: wallet.authToken });
      const payload: PaymentPayload = { cluster: "devnet", mint: USDC_DEVNET_MINT, decimals: USDC_DECIMALS, asset: "USDC",
        amount: built.amountBaseUnits.toString(), from: wallet.connectedAddress, to, signature, status: "pending", memo,
        ...(details && { fiat: details.fiat, settleId: details.settleId }) };
      const node = createSignedNode({ roomId, parentId, author: identity, type: "payment", payload,
        lamport: nextLamport(maxLamport(get().nodes[roomId] ?? [])) }, secretKey);
      submitted = { node, block: { blockhash: built.transaction.recentBlockhash!, lastValidBlockHeight: built.lastValidBlockHeight } };
      await storage.setItem(key, submitted);
    }

    const { node, block } = submitted;
    if (!isType(node, "payment") || node.roomId !== roomId || node.author.did !== identity.did || verifyNode(node) !== "verified" ||
        !node.payload.signature || node.payload.status !== "pending" || node.payload.settleId !== details?.settleId) {
      throw new Error("Could not verify the saved transfer. Check the wallet history.");
    }
    const p = node.payload;
    const request = p.settleId ? get().nodes[roomId]?.find((n) => n.id === p.settleId) : undefined;
    if (p.settleId && !request) throw new Error("Reopen the bill to check the submitted transfer.");
    const expected = p.fiat ? { amount: p.amount, mint: USDC_DEVNET_MINT, from: p.from, to: p.to,
      memo: request ? billMemo(request, node.author.did) : undefined } : undefined;
    const signature = node.payload.signature;
    try {
      if (recovering && expected) {
        // A landed transfer remains readable after its blockhash expires.
        await assertExpectedTransfer(connection, signature, "confirmed", expected).catch((error: unknown) => {
          if (error instanceof PaymentMismatchError || error instanceof TransferFailedError) throw error;
          return confirmSignature(connection, signature, block, "confirmed", { expected });
        });
      } else {
        await confirmSignature(connection, signature, block, "confirmed", { expected });
      }
    } catch (error) {
      if (error instanceof PaymentMismatchError || error instanceof TransferFailedError) {
        await storage.removeItem(key);
        throw error;
      }
      throw new Error("Transfer submitted. Tap again to check its receipt.");
    }
    const confirmed = { ...node, payload: { ...p, status: "confirmed" as const } };
    confirmed.sig = signNode(confirmed, secretKey);
    await append(storage, confirmed);
    await storage.removeItem(key);
    if (recovering && (to !== p.to || uiAmount !== fromBaseUnits(p.amount) || details?.fiat.amount !== p.fiat?.amount ||
        details?.fiat.currency !== p.fiat?.currency)) throw new Error("Your earlier payment is recorded. Review this new payment before sending.");
    return confirmed;
  } finally {
    paying.delete(key);
  }
}
