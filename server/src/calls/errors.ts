const errors = {
  bad_request: [400, "Check the call fields and try again."],
  room_forbidden: [403, "Join this room to access its calls."],
  wrong_device: [403, "Post a new call with the device named in the receipt."],
  not_finalized: [409, "Wait for the transaction to finalize and try again."],
  price_pending: [409, "The entry candle is still open. Retry this signature after it closes."],
  wrong_cluster: [503, "The configured RPC serves a different Solana cluster."],
  failed_transaction: [422, "The transaction did not succeed."],
  wrong_signer: [422, "The caller must sign as the transaction fee payer."],
  wrong_memo: [422, "The transaction must carry the memo for this call."],
  wrong_time: [422, "The block time must be within ten minutes of the call."],
  signature_conflict: [409, "This signature already verifies a different call or cluster."],
  invalid_attestation: [422, "Use a Seeker attestation for the caller and device on this call."],
  store_full: [409, "The call history is full."],
  busy: [429, "Call verification is busy. Try again shortly."],
  rpc_unavailable: [503, "The Solana RPC could not verify the transaction. Try again shortly."],
} as const;

export class CallError extends Error {
  readonly statusCode: number;
  constructor(readonly code: keyof typeof errors) {
    super(errors[code][1]);
    this.statusCode = errors[code][0];
  }
}
