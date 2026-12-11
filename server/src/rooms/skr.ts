import { parseWalletBinding, verifyWalletBinding } from "../agent/skills.js";
import { MarketCache } from "../market/cache.js";

const BINDING_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const BADGE_TTL_MS = 30_000;
const BADGE_DEADLINE_MS = 15_000;
const BADGE_BATCH_SIZE = 8;

export interface RoomWallet {
  walletAddress: string;
  version: number;
  expiresAt: number;
}

export type SkrReader = (wallet: string, signal: AbortSignal) => Promise<boolean>;

export class SkrAccessError extends Error {
  constructor(readonly code: "skr_binding_required" | "skr_required" | "skr_unavailable") {
    super({
      skr_binding_required: "Bind your wallet in Wallet before joining this room.",
      skr_required: "This room requires SKR in your bound wallet.",
      skr_unavailable: "Could not check SKR on Solana mainnet. Try again shortly.",
    }[code]);
  }

  get statusCode() { return this.code === "skr_unavailable" ? 503 : 403; }
}

export function verifiedRoomWallet(input: unknown, did: string, now = Date.now()): RoomWallet | undefined {
  const binding = parseWalletBinding(input);
  if (!binding || !Number.isSafeInteger(binding.version) || !/^[a-f0-9]{32}$/.test(binding.nonce) ||
    !verifyWalletBinding(binding, did, binding.walletAddress, now)) return;
  const issuedAt = Date.parse(binding.issuedAt);
  const expiresAt = Date.parse(binding.expiresAt);
  if (expiresAt <= now || expiresAt <= issuedAt || expiresAt - issuedAt > BINDING_TTL_MS ||
    new Date(issuedAt).toISOString() !== binding.issuedAt || new Date(expiresAt).toISOString() !== binding.expiresAt) return;
  return { walletAddress: binding.walletAddress, version: binding.version, expiresAt };
}

/** Badge reads coalesce briefly. Invite admission always uses a fresh finalized read. */
export function roomHolderLookup(readSkr: SkrReader) {
  const cache = new MarketCache<boolean>({ maxEntries: 1024 });
  return async (wallets: readonly (RoomWallet & { did: string })[], signal: AbortSignal) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(BADGE_DEADLINE_MS)]);
    const holders: string[] = [];
    let unavailable = false;
    for (let i = 0; i < wallets.length; i += BADGE_BATCH_SIZE) {
      if (deadline.aborted) return { holders, unavailable: true };
      const batch = wallets.slice(i, i + BADGE_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(async ({ walletAddress }) => (
        cache.get(walletAddress, BADGE_TTL_MS, () => readSkr(walletAddress, deadline))
      )));
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected" || result.value.stale) unavailable = true;
        else if (result.value.value === true && batch[index].expiresAt > Date.now()) holders.push(batch[index].did);
      }
    }
    return { holders, unavailable };
  };
}
