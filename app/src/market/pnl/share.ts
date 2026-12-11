import type { SessionSigner } from "../../bridge/session";
import type { PnlCardPayload } from "../../model/pnl-card";
import { loadBinding } from "../../solana/binding";
import { createMarketClient, MarketClientError } from "../client";

export class PnlBindingRequired extends Error {
  constructor() {
    super("Connect a wallet and bind it to your identity in Wallet.");
    this.name = "PnlBindingRequired";
  }
}

export async function readPnlToShare(signer: SessionSigner, signal?: AbortSignal): Promise<PnlCardPayload> {
  const binding = await loadBinding(signer.did).catch(() => null);
  if (!binding) throw new PnlBindingRequired();
  const snapshot = await createMarketClient({ signer }).walletPnl(binding.walletAddress, signal).catch((error: unknown) => {
    if (error instanceof MarketClientError && error.code === "not_found") {
      throw new Error("No PnL data for your bound wallet. Check your address in Wallet.");
    }
    throw error;
  });
  if (snapshot.stale) throw new Error("Fresh PnL is unavailable. Try sharing again shortly.");

  // A slow lookup must not publish the previous wallet after an intervening rebind.
  const current = await loadBinding(signer.did).catch(() => null);
  if (!current || current.walletSignature !== binding.walletSignature) {
    throw new Error("Your wallet binding changed. Try sharing again.");
  }
  return { binding: current, snapshot };
}
