import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { requireAuth } from "../protection/gate";
import { getConnection } from "../solana/config";
import { useWallet } from "../solana/store";
import { walletChainForCluster } from "../solana/transaction-network";
import { signAndSendTransaction, WalletAccountChangedError } from "../solana/wallet";
import {
  isCallCluster, isCallPrice, isCallSignature, isCallSymbol, MAX_CALL_NOTE_LENGTH,
  type CallCluster, type CallNodePayload, type CallPayload,
} from "../model/call";
import { buildCallMemoTransaction } from "./memo";
import { buildCallPayload } from "./payload";

const MAX_QUOTE_AGE_MS = 2 * 60_000;
const BLOCKHASH_TIMEOUT_MS = 15_000;

export type CallDraft = Pick<CallPayload, "room" | "token" | "direction" | "horizon" | "entryPriceUsd" | "entryAt">
  & Pick<CallNodePayload, "note" | "symbol">;

export function isRecentCallQuote(price: unknown, at: string, now = Date.now()): price is string {
  return isCallPrice(price) && /[1-9]/.test(price) && Math.abs(now - Date.parse(at)) <= MAX_QUOTE_AGE_MS;
}

async function latestBlockhash(cluster: CallCluster) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      getConnection(cluster).getLatestBlockhash("confirmed"),
      new Promise<never>((_, reject) => { timer = setTimeout(reject, BLOCKHASH_TIMEOUT_MS); }),
    ]);
  } catch {
    throw new Error("Could not reach Solana. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}

let signing = false;

/** Return a receipt only after the wallet supplies a transaction signature. */
export async function signCall(draft: CallDraft, did: string, cluster: CallCluster): Promise<CallNodePayload | null> {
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
    const blockhash = await latestBlockhash(cluster);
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
      const code = (error as { code?: unknown } | null)?.code;
      // MWA ERROR_NOT_SIGNED and the wallet closing the session both leave no receipt.
      if (code === -3 || code === "ERROR_SESSION_CLOSED") return null;
      if (error instanceof WalletAccountChangedError) throw error;
      throw new Error("Wallet could not send the call. Check its SOL balance and try again.");
    }
    if (!isCallSignature(signature)) throw new Error("Wallet did not return a valid transaction signature.");
    return { call, signature, cluster, symbol, note };
  } finally {
    signing = false;
  }
}
