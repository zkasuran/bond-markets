# Room calls

Send the device session bearer with all three routes. The [call vector](../../test/contracts/call-vector.json) pins the wallet payload, sorted UTF-8 JSON, SHA-256 digest and Memo program text.

| Route | Receipt |
| --- | --- |
| `POST /v1/calls/verify` | Send `{call, signature, cluster}` with `devnet` or `mainnet-beta`. Add the optional `attestation` from `/v1/seeker/verify` to bind the call to its Seeker mint. [Example response](../../test/contracts/calls-verify.json) |
| `GET /v1/calls?room=...` | Calls in chain-time order, newest first. Each row includes the wallet's original payload, verified entry candle, maturity and current or settled return. [Example history](../../test/contracts/calls.json) |
| `GET /v1/calls/leaderboard?room=...` | One row per wallet or attested Seeker mint. Rank uses average resolved return then total calls. [Example leaderboard](../../test/contracts/calls-leaderboard.json) |

`blockTime` is in Unix seconds. The signed `call.entryPriceUsd` records what the caller saw. `entry.priceUsd` is the top pool's close for the block time and is the denominator for scoring. `entry.tf` identifies the 1, 5 or 15 minute candle used. Retry the same signature on `not_finalized` or `price_pending`.

An open call uses the spot quote with its `priceAsOf` and `stale` flag. At `resolvesAt` the server looks up the horizon candle and saves it as `exit`. `awaiting_price` means that close is pending. Returns and hit rates are percentages encoded as decimal strings. Ranking and wins use exact ratios before display rounding. An unscored caller has `null` for the three percentage fields.
