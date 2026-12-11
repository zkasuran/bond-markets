# Seeker ownership proof

Use the member's Bond device session as the bearer for all three routes. The device and wallet can have different keys.

1. `GET /v1/seeker/siws` returns the SIWS payload. Pass it unchanged as `sign_in_payload` when authorizing with Mobile Wallet Adapter on `solana:mainnet`.
2. `POST /v1/seeker/verify` takes `{ nonce, signInResult, did }`. Use the payload's `nonce`, the raw MWA `sign_in_result` and the session's device DID. A challenge lasts ten minutes and one verification attempt consumes it.
3. `GET /v1/seeker/key` returns `{ publicKey }`. Fetch this key from the trusted Bond server and cache it for offline checks.

The attestation signs the UTF-8 bytes of `JSON.stringify({ did, issuedAt, sgtMint, wallet })` in that key order. Verify `sig` (base64url) with `publicKey` (raw Ed25519 in base58). Match the signed `did` and `wallet` to the member receiving the badge. `issuedAt` is the time the server checked ownership. Count callers by `sgtMint`.

The [SIWS payload](../../test/contracts/seeker-siws.json), [attestation](../../test/contracts/seeker-verify.json) and [public key](../../test/contracts/seeker-key.json) are matching test responses from generated device and wallet keys with a synthetic Token-2022 mint.

| Setting | Use |
| --- | --- |
| `IDENTITY_DOMAIN` | The wallet-facing identity host, optionally with a port. Defaults to `localhost`. The SIWS URI uses HTTPS. |
| `SOLANA_MAINNET_RPC` | The mainnet RPC endpoint. Defaults to `https://api.mainnet-beta.solana.com`. The server checks the genesis hash before reading finalized holdings. |
| `DATA_DIR` | Persistent state, default `server/data/`. Back up the signing key and `seeker-claims/` together. Each claimed mint has one immutable JSON record. |
| `SERVER_SIGNING_SECRET` | Optional 32-byte Ed25519 seed in standard padded base64 or unpadded base64url. When unset the server generates `seeker-signing.key` with mode `0600`. |

Verification errors carry a `code`. `expired_nonce` or `invalid_nonce` calls for a fresh challenge. `wrong_domain` and `bad_signature` identify a mismatched proof. `no_sgt` means the wallet has no eligible token. `sgt_claimed` means every held mint is already bound to another wallet. `rpc_unavailable` means the mainnet check could not complete.
