import { Buffer } from "buffer";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import type { CallPayload } from "../model/call";
import type { BlockhashContext } from "../solana/confirm";
import { callMemo } from "./payload";

// The call protocol pins this program rather than the default id in @solana/spl-memo.
const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export function buildCallMemoTransaction(call: CallPayload, blockhash: BlockhashContext): Transaction {
  const payer = new PublicKey(call.caller);
  return new Transaction({ ...blockhash, feePayer: payer }).add(new TransactionInstruction({
    programId: MEMO_PROGRAM,
    keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from(callMemo(call), "utf8"),
  }));
}
