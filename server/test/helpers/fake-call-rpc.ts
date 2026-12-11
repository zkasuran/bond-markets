import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { base58Encode } from "../../src/agent/skills.js";
import { callMemo, MEMO_PROGRAM, type CallPayload } from "../../src/calls/spec.js";

export function signedAnchor(call: CallPayload, payer: Keypair, options: {
  memos?: string[]; program?: PublicKey; cosigner?: Keypair;
} = {}) {
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() });
  for (const memo of options.memos ?? [callMemo(call)]) tx.add(new TransactionInstruction({
    programId: options.program ?? new PublicKey(MEMO_PROGRAM),
    keys: options.cosigner ? [{ pubkey: options.cosigner.publicKey, isSigner: true, isWritable: false }] : [],
    data: Buffer.from(memo, "utf8"),
  }));
  tx.sign(payer, ...(options.cosigner ? [options.cosigner] : []));
  return { signature: base58Encode(tx.signature!), wire: tx.serialize().toString("base64") };
}

export function fakeCallRpc() {
  const records = new Map<string, { wire: string; blockTime: number | null; confirmation?: string; failed?: boolean }>();
  const reads: { url: string; method: string; params: unknown[] }[] = [];
  const send: typeof fetch = async (input, init) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    reads.push({ url: String(input), method, params });
    const statusRead = method === "getSignatureStatuses";
    const record = records.get(statusRead ? params[0][0] : params[0]);
    const err = record?.failed ? { InstructionError: [0, "InvalidInstructionData"] } : null;
    const slot = 378914321;
    const confirmationStatus = record?.confirmation ?? "finalized";
    let result;
    if (method === "getGenesisHash") {
      result = String(input) === (process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com")
        ? "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" : "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
    } else if (statusRead) {
      result = { context: { slot }, value: [record ? {
        slot, err, confirmations: confirmationStatus === "finalized" ? null : 1,
        status: err ? { Err: err } : { Ok: null }, confirmationStatus,
      } : null] };
    } else if (method === "getTransaction" && params[1].encoding === "base64") {
      result = !record || (params[1].commitment === "finalized" && confirmationStatus !== "finalized") ? null : {
        slot, blockTime: record.blockTime, version: "legacy", transaction: [record.wire, "base64"],
        meta: { err, fee: 5000, preBalances: [5001, 1], postBalances: [1, 1], innerInstructions: [], logMessages: [] },
      };
    } else throw new Error("Unexpected fixture RPC request");
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  return { records, reads, send };
}
