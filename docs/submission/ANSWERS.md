# Bond Markets submission answers

Each field starts with the answer text. The code links below it are reference material.

## Project name

Bond Markets

Code: [Android app name](../../app/app.json) and [wallet app identity](../../app/src/constants/app-identity.ts).

## One-line pitch

The Seeker group chat where every price, call and PnL comes with a receipt.

Code: [Room thread](../../app/src/app/room/[roomId]/index.tsx), [token card](../../app/src/components/thread/TokenCard.tsx), [call receipt](../../app/src/calls/CallReceipt.tsx) and [PnL receipt](../../app/src/market/pnl/PnlReceipt.tsx).

## How we use the Coingecko API

Coingecko data turns a Solana mint or token link into a price card the room can reuse. The signed card keeps the posting quote and compares it with the current price. Token info, holder concentration and pool liquidity feed the safety report. @scout uses those same market tools to answer in the thread.

Coingecko candles price a call at its Solana block time. New quotes drive alert rules. The wallet PnL endpoint supplies realized and unrealized figures the room can check again. The USDC rate turns a bill in INR into the amount the wallet sends. The server makes the Coingecko requests and the app credits the source on its cards.

Code: [Card snapshot](../../app/src/components/thread/TokenCardOffer.tsx), [signed posts](../../app/src/state/store.ts), [card comparison](../../app/src/components/thread/TokenCard.tsx), [safety data](../../server/src/market/safety-data.ts), [safety verdict](../../server/src/market/safety.ts) and [Scout tools](../../server/src/agent/market-tools.ts).

Code: [Call verification route](../../server/src/calls/routes.ts), [candle lookup](../../server/src/market/candles.ts), [alert evaluator](../../server/src/alerts/engine.ts), [wallet PnL reader](../../server/src/market/wallet-pnl.ts), [PnL recheck](../../app/src/market/pnl/PnlReceipt.tsx), [fiat rate](../../server/src/market/fiat.ts), [payment quote](../../app/src/components/thread/PaySheet.tsx), [server-side Coingecko client](../../server/src/market/client.ts) and [in-app credit](../../app/src/market/PoweredByCoingecko.tsx).

## How we use Solana

Bond Markets uses Mobile Wallet Adapter on Android. The phone signs room posts with its Ed25519 identity. The connected wallet signs a binding message so other members can verify which wallet a PnL card belongs to.

For a call, the wallet signs a Solana Memo transaction with the hash of the call. The server checks finality, the signer and the memo before accepting the block time as the call's entry time. The thread links to Solana Explorer. For payments, the wallet sends SPL USDC on devnet and the thread keeps the amount, the signature and the fiat quote when one was used. Call transactions default to devnet. Market and PnL data describe Solana mainnet.

On Seeker, the Wallet screen offers Connect with Seeker. A Sign In With Solana signature and a mainnet Seeker Genesis Token check give the member a Seeker badge in the room.

Code: [Onboarding wallet flow](../../app/src/onboarding/WalletStep.tsx), [MWA signing](../../app/src/solana/wallet.ts), [room node signing](../../app/src/identity/sign.ts) and [PnL binding check](../../app/src/model/pnl-card.ts).

Code: [Call transaction](../../app/src/calls/sign-call.ts), [memo builder](../../app/src/calls/memo.ts), [anchor checks](../../server/src/calls/anchor.ts), [Explorer link](../../app/src/calls/CallReceipt.tsx), [USDC transfer](../../app/src/solana/usdc.ts), [payment record](../../app/src/settle/payments.ts), [default call network](../../app/src/state/store.ts) and [Solana market routes](../../server/src/market/routes.ts).

Code: [Seeker Connect](../../app/src/seeker/connect.tsx), [verification flow](../../app/src/seeker/VerifySeeker.tsx), [Genesis Token check](../../server/src/seeker/route.ts) and [room badge](../../app/src/components/thread/MessageNode.tsx).

## Feedback on the Coingecko API

We could use the same Solana mint for the token quote, safety report and candle lookup. That made it easy to carry one token from the room card through to a scored call. For historical candles, an explicit error for a gap versus an unknown pool would make it easier to explain why a call is still waiting for its entry price.

Code: [Market quote and safety lookup](../../server/src/market/service.ts), [historical candle fallback](../../server/src/market/candles.ts) and [pending price handling](../../server/src/calls/routes.ts).
