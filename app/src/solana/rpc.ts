import type { Commitment, Connection } from "@solana/web3.js";
import { isOffline } from "../utils/network-state";
import { CHECK_CONNECTION, OfflineError, requireConnection } from "../utils/offline";

const BLOCKHASH_TIMEOUT_MS = 15_000;
const BLOCKHASH_RETRY_MS = 750;

export const SOLANA_UNREACHABLE = `Could not reach Solana. ${CHECK_CONNECTION} Then try again.`;

/** Only the unsigned blockhash read is retried. A hung read cannot reach the wallet. */
export async function readLatestBlockhash(connection: Pick<Connection, "getLatestBlockhash">, commitment?: Commitment) {
  requireConnection();
  const deadline = Date.now() + BLOCKHASH_TIMEOUT_MS;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let backoff: ReturnType<typeof setTimeout> | undefined;
  const stopped = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(SOLANA_UNREACHABLE)), BLOCKHASH_TIMEOUT_MS);
  });

  async function read() {
    try {
      return await connection.getLatestBlockhash(commitment);
    } catch (error) {
      if (Date.now() + BLOCKHASH_RETRY_MS >= deadline) throw error;
      requireConnection();
      await new Promise<void>((resolve) => { backoff = setTimeout(resolve, BLOCKHASH_RETRY_MS); });
      if (Date.now() >= deadline) throw error;
      requireConnection();
      return connection.getLatestBlockhash(commitment);
    }
  }

  try {
    return await Promise.race([read(), stopped]);
  } catch (error) {
    if (error instanceof OfflineError || isOffline()) throw new OfflineError();
    throw new Error(SOLANA_UNREACHABLE);
  } finally {
    clearTimeout(timeout);
    clearTimeout(backoff);
  }
}
