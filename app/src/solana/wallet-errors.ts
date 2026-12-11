import { OfflineError } from "../utils/offline";

/** The authorized wallet must still match the payer or address of the pending action. */
export class WalletAccountChangedError extends Error {
  constructor(readonly expectedAddress: string, readonly actualAddress: string) {
    super("Wallet account changed. Reconnect and rebuild this action for the current account.");
    this.name = "WalletAccountChangedError";
  }
}

function walletErrorCode(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

/** Only treat a rejection as a cancellation when the adapter confirms no approval. */
export function isWalletCancelled(error: unknown): boolean {
  const code = walletErrorCode(error);
  return code === -3 || code === "ERROR_ASSOCIATION_CANCELLED" ||
    code === "Session not established: Local association cancelled by user";
}

export function isAuthTokenInvalidError(error: unknown): boolean {
  if (walletErrorCode(error) === -1) return true;
  const message = String((error as Error)?.message ?? error).toLowerCase();
  return message.includes("authorization request failed") || message.includes("auth_token") ||
    message.includes("token expired") || message.includes("token revoked") || message.includes("reauthorize failed");
}

export function walletIssueMessage(error: unknown): string | undefined {
  if (error instanceof WalletAccountChangedError || error instanceof OfflineError) return error.message;
  if (walletErrorCode(error) === "ERROR_WALLET_NOT_FOUND") {
    return "No Solana wallet found. Install a Mobile Wallet Adapter wallet then connect it in Bond.";
  }
  if (isAuthTokenInvalidError(error)) return "Wallet authorization failed. Reconnect in the Wallet tab then try again.";
}

export function paymentWalletMessage(error: unknown): string {
  if (isWalletCancelled(error)) return "Payment cancelled. Review it before trying again.";
  return walletIssueMessage(error) ?? "Could not confirm the wallet sent this payment. Check wallet activity before trying again.";
}
