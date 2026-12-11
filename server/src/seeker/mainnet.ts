import { getSeekerGenesisTokens } from "@solana-mobile/skr-genesis-token";
import { address, createSolanaRpcFromTransport, isAddress, type RpcTransport } from "@solana/kit";
import { MAX_CONCURRENT_UPSTREAM } from "../limits.js";
import { SeekerError } from "./errors.js";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const RPC_TIMEOUT_MS = 15_000;
const MAX_RPC_BYTES = 4 * 1024 * 1024;

// These three read methods carry addresses, base64 mint data and string token amounts.
// Bound the decompressed bytes before the SDK sees any JSON from the configured RPC.
function transport(url: string): RpcTransport {
  return async ({ payload, signal }) => {
    const response = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(payload), redirect: "error", signal,
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error("RPC request failed");
    }
    const chunks: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > MAX_RPC_BYTES) throw new Error("RPC response too large");
      chunks.push(chunk);
    }
    const envelope = JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
    if (envelope?.jsonrpc !== "2.0" || envelope.id !== (payload as { id: string }).id) {
      throw new Error("RPC response did not match the request");
    }
    return envelope;
  };
}

export function mainnetSgtReader(url: string) {
  const rpc = createSolanaRpcFromTransport(transport(url));
  let active = 0;
  return async (wallet: string, signal: AbortSignal): Promise<string[]> => {
    if (active >= MAX_CONCURRENT_UPSTREAM) {
      throw new SeekerError(503, "rpc_busy", "Seeker verification is busy. Try again shortly.");
    }
    const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(RPC_TIMEOUT_MS)]);
    active++;
    try {
      if (await rpc.getGenesisHash().send({ abortSignal }) !== MAINNET_GENESIS) {
        throw new Error("Not the mainnet RPC");
      }
      const tokens = await getSeekerGenesisTokens(rpc, address(wallet), { abortSignal, commitment: "finalized" });
      return tokens.map(({ mint }) => {
        if (typeof mint !== "string" || !isAddress(mint)) throw new Error("Invalid RPC mint");
        return mint;
      });
    } catch {
      throw new SeekerError(503, "rpc_unavailable", "Solana mainnet could not verify holdings. Sign in again shortly.");
    } finally {
      active--;
    }
  };
}
