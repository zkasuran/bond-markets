import { randomUUID } from "node:crypto";
import { PACKET_DATA_SIZE, VersionedTransaction } from "@solana/web3.js";
import { base58Encode, verifyEd25519 } from "../agent/skills.js";
import { MAX_UNIX_SECONDS } from "../market/candles.js";
import { object } from "../market/shape.js";
import { CallError } from "./errors.js";
import { callMemo, MEMO_PROGRAM, type CallCluster, type CallPayload } from "./spec.js";

const MAX_CLOCK_DIFFERENCE_MS = 10 * 60_000;
const RPC_TIMEOUT_MS = 6_000;
const MAX_RPC_BYTES = 256 * 1024;
// Anza's published genesis hashes identify the ledger even when an operator changes RPC hosts.
const GENESIS = {
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
};

async function rpc(url: string, method: string, params: unknown[], send: typeof fetch): Promise<unknown> {
  const id = randomUUID();
  try {
    const res = await send(url, {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new Error();
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of res.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_RPC_BYTES) throw new Error();
      chunks.push(chunk);
    }
    const envelope = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (envelope?.id === id && envelope.jsonrpc === "2.0" && !envelope.error && "result" in envelope) return envelope.result;
  } catch {
    // RPC URLs and error bodies can contain provider credentials.
  }
  throw new CallError("rpc_unavailable");
}

function readTransaction(value: unknown): VersionedTransaction {
  if (Array.isArray(value) && value[1] === "base64" && typeof value[0] === "string" &&
      value[0].length <= 4 * Math.ceil(PACKET_DATA_SIZE / 3)) {
    const wire = Buffer.from(value[0], "base64");
    try {
      if (wire.toString("base64") === value[0]) return VersionedTransaction.deserialize(wire);
    } catch {
      // Reject malformed wire data before inspecting any instruction.
    }
  }
  throw new CallError("rpc_unavailable");
}

/** A finalized status and transaction from the same cluster and slot, bound to the requested signature. */
export async function verifyAnchor(call: CallPayload, signature: string, endpoint: { url: string; cluster: CallCluster }, send = globalThis.fetch): Promise<number> {
  const { url, cluster } = endpoint;
  if (await rpc(url, "getGenesisHash", [], send) !== GENESIS[cluster]) throw new CallError("wrong_cluster");
  const statuses = object(await rpc(url, "getSignatureStatuses", [[signature], { searchTransactionHistory: true }], send));
  const status = Array.isArray(statuses?.value) ? object(statuses.value[0]) : undefined;
  if (status?.confirmationStatus !== "finalized") throw new CallError("not_finalized");
  if (status.err !== null) throw new CallError("failed_transaction");

  const result = object(await rpc(url, "getTransaction", [signature, {
    commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0,
  }], send));
  if (!result) throw new CallError("not_finalized");
  if (!Number.isSafeInteger(result.slot) || result.slot !== status.slot) throw new CallError("rpc_unavailable");
  if (object(result.meta)?.err !== null) throw new CallError("failed_transaction");
  const { blockTime } = result;
  if (typeof blockTime !== "number" || !Number.isSafeInteger(blockTime) || blockTime < 0 || blockTime > MAX_UNIX_SECONDS ||
      Math.abs(blockTime * 1_000 - Date.parse(call.entryAt)) > MAX_CLOCK_DIFFERENCE_MS) throw new CallError("wrong_time");

  const { message, signatures } = readTransaction(result.transaction);
  const payer = message.staticAccountKeys[0];
  if (payer?.toBase58() !== call.caller || !signatures[0] || base58Encode(signatures[0]) !== signature ||
      !verifyEd25519(message.serialize(), signatures[0], payer.toBytes())) throw new CallError("wrong_signer");
  // Only a top-level instruction in the signed message anchors a call. Program logs are not instructions.
  const memos = message.compiledInstructions.filter((ix) => message.staticAccountKeys[ix.programIdIndex]?.toBase58() === MEMO_PROGRAM);
  if (memos.length !== 1 || !Buffer.from(memos[0].data).equals(Buffer.from(callMemo(call), "utf8"))) throw new CallError("wrong_memo");
  return blockTime;
}
