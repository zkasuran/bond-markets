// USDC transfer builder for Bond payments. Builds an unsigned transaction the connected
// wallet signs and sends through Mobile Wallet Adapter (see wallet.signAndSendTransaction).
// USDC is the payment rail for the marketplace: a human pays another member or an agent
// pays for a skill. The payment is a transferChecked so the mint and decimals are
// asserted on-chain. The recipient token account is created idempotently so a first-time
// receiver does not have to open one first. Defaults to devnet USDC (6 decimals).
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { USDC_DECIMALS, USDC_DEVNET_MINT } from "./config";
import { readLatestBlockhash } from "./rpc";
import { fromBaseUnits, toBaseUnits } from "./usdc-amount";
export { fromBaseUnits, toBaseUnits, MAX_U64, MAX_AMOUNT_INPUT_LEN } from "./usdc-amount";

export interface UsdcTransfer {
  /** The unsigned transaction, feePayer and blockhash set, ready for the wallet. */
  transaction: Transaction;
  from: PublicKey;
  to: PublicKey;
  fromTokenAccount: PublicKey;
  toTokenAccount: PublicKey;
  amountBaseUnits: bigint;
  uiAmount: string;
  mint: PublicKey;
  decimals: number;
  lastValidBlockHeight: number;
}

/** Build a USDC transfer of `uiAmount` from `from` to `to`. The returned transaction is
 *  unsigned: hand it to wallet.signAndSendTransaction. `from` pays the fee and any rent
 *  for the recipient token account. */
export async function buildUsdcTransfer(
  connection: Connection,
  from: PublicKey,
  to: PublicKey,
  uiAmount: number | string,
  options: { mint?: PublicKey; decimals?: number } = {},
): Promise<UsdcTransfer> {
  const decimals = options.decimals ?? USDC_DECIMALS;
  const mint = options.mint ?? new PublicKey(USDC_DEVNET_MINT);
  const amountBaseUnits = toBaseUnits(uiAmount, decimals);
  if (amountBaseUnits <= 0n) {
    throw new Error("Transfer amount must be greater than zero");
  }

  const fromTokenAccount = getAssociatedTokenAddressSync(mint, from);
  const toTokenAccount = getAssociatedTokenAddressSync(mint, to);

  const createRecipientAta = createAssociatedTokenAccountIdempotentInstruction(
    from,
    toTokenAccount,
    to,
    mint,
  );
  const transfer = createTransferCheckedInstruction(
    fromTokenAccount,
    mint,
    toTokenAccount,
    from,
    amountBaseUnits,
    decimals,
  );

  const { blockhash, lastValidBlockHeight } = await readLatestBlockhash(connection);
  const transaction = new Transaction({ feePayer: from, blockhash, lastValidBlockHeight }).add(
    createRecipientAta,
    transfer,
  );

  return {
    transaction,
    from,
    to,
    fromTokenAccount,
    toTokenAccount,
    amountBaseUnits,
    uiAmount: fromBaseUnits(amountBaseUnits, decimals),
    mint,
    decimals,
    lastValidBlockHeight,
  };
}

/** Read an owner's USDC balance. A missing token account means a zero balance, not an
 *  error, so a wallet that has never held USDC still renders cleanly. */
export async function getUsdcBalance(
  connection: Connection,
  owner: PublicKey,
  options: { mint?: PublicKey; decimals?: number } = {},
): Promise<{ amountBaseUnits: bigint; uiAmount: string }> {
  const decimals = options.decimals ?? USDC_DECIMALS;
  const mint = options.mint ?? new PublicKey(USDC_DEVNET_MINT);
  const tokenAccount = getAssociatedTokenAddressSync(mint, owner);
  try {
    const account = await getAccount(connection, tokenAccount);
    return {
      amountBaseUnits: account.amount,
      uiAmount: fromBaseUnits(account.amount, decimals),
    };
  } catch {
    return { amountBaseUnits: 0n, uiAmount: "0" };
  }
}
