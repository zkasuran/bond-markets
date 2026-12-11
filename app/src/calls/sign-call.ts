import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { requireAuth } from "../protection/gate";
import { getConnection } from "../solana/config";
import { readLatestBlockhash } from "../solana/rpc";
import { useWallet } from "../solana/store";
import { walletChainForCluster } from "../solana/transaction-network";
import { signAndSendTransaction } from "../solana/wallet";
import { isWalletCancelled, walletIssueMessage } from "../solana/wallet-errors";
import { requireConnection } from "../utils/offline";
import {
  isCallCluster, isCallPrice, isCallSignature, isCallSymbol, MAX_CALL_NOTE_LENGTH,
  type CallCluster, type CallNodePayload, type CallPayload,
} from "../model/call";
import { buildCallMemoTransaction } from "./memo";
import { buildCallPayload } from "./payload";

const MAX_QUOTE_AGE_MS = 2 * 60_000;

export type CallDraft = Pick<CallPayload, "room" | "token" | "direction" | "horizon" | "entryPriceUsd" | "entryAt">
  & Pick<CallNodePayload, "note" | "symbol">;

export function isRecentCallQuote(price: unknown, at: string, now = Date.now()): price is string {
  return isCallPrice(price) && /[1-9]/.test(price) && Math.abs(now - Date.parse(at)) <= MAX_QUOTE_AGE_MS;
}

let signing = false;

/** Return a receipt only after the wallet supplies a transaction signature. */
export async function signCall(draft: CallDraft, did: string, cluster: CallCluster): Promise<CallNodePayload | null> {
  requireConnection();
  const { available, connectedAddress, authToken } = useWallet.getState();
  if (!available || !connectedAddress || !authToken) throw new Error("Connect a wallet to sign this call.");
  if (signing) throw new Error("Finish signing the other call first.");
  if (!isCallCluster(cluster)) throw new Error("Choose a call network in Settings.");
  if (!isRecentCallQuote(draft.entryPriceUsd, draft.entryAt)) throw new Error("Refresh the entry quote and try again.");
  const note = draft.note?.trim() || undefined;
  if (note && note.length > MAX_CALL_NOTE_LENGTH) throw new Error(`Keep the note to ${MAX_CALL_NOTE_LENGTH} characters.`);
  const symbol = isCallSymbol(draft.symbol) ? draft.symbol : undefined;
  const call = buildCallPayload({ ...draft, did, caller: connectedAddress, nonce: bytesToHex(randomBytes(8)) });

  signing = true;
  try {
    const gate = await requireAuth("unlockKey", { reason: "sign this call" });
    if (!gate.ok) {
      if (gate.outcome === "cancelled") return null;
      throw new Error(gate.outcome === "no_pin"
        ? "Set a PIN in Protection to sign calls."
        : "Could not unlock signing. Check Protection and try again.");
    }
    if (!isRecentCallQuote(call.entryPriceUsd, call.entryAt)) throw new Error("Refresh the entry quote and try again.");
    const blockhash = await readLatestBlockhash(getConnection(cluster), "confirmed");
    if (!isRecentCallQuote(call.entryPriceUsd, call.entryAt)) throw new Error("Refresh the entry quote and try again.");
    const wallet = useWallet.getState();
    if (wallet.connectedAddress !== call.caller || !wallet.authToken) throw new Error("Wallet changed. Reopen the call and try again.");
    const transaction = buildCallMemoTransaction(call, blockhash);
    let signature: string;
    try {
      signature = await signAndSendTransaction(transaction, {
        authToken: wallet.authToken,
        walletUriBase: wallet.walletUriBase,
        chain: walletChainForCluster(cluster),
      });
    } catch (error) {
      if (isWalletCancelled(error)) return null;
      throw new Error(walletIssueMessage(error) ?? "Could not confirm the wallet sent this call. Check wallet activity before trying again.");
    }
    if (!isCallSignature(signature)) throw new Error("The wallet returned no valid signature. Check wallet activity before trying again.");
    return { call, signature, cluster, symbol, note };
  } finally {
    signing = false;
  }
}
