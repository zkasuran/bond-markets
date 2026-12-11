# Bond Markets

**The Seeker group chat where every price, call and PnL comes with a receipt.**

[Try it](#try-it-in-60-seconds) · [Build the APK](docs/DAPP-STORE.md) · [Receipts](#what-your-room-keeps) · [Run locally](#run-locally) · [Long Tail: Seeker Mobile Apps](https://earn.superteam.fun/listing/long-tail-seeker-mobile-apps-with-coingecko-data/)

Drop `$JUP` in your crew's [room](app/src/app/room/%5BroomId%5D/index.tsx). When you come back tomorrow, the [card](app/src/components/thread/TokenCard.tsx) still has the price from your post and shows how far the latest quote moved. A [signed call](app/src/calls/CallReceipt.tsx) adds a Solana transaction you can open in the explorer.

<img src="docs/evidence/device-e2e/09-call-signed.png" width="320" alt="Android Market chat showing a JUP up call for 24 hours with a pending status and a Solana devnet explorer link">

[Recorded Android run](docs/evidence/device-e2e/README.md): Fake Wallet signs the memo and simulates submission. The receipt shows **Call pending**.

## Try it in 60 seconds

| Step | What to do |
| --- | --- |
| 1. Install | Open the submission APK on Android or [run the app locally](#run-locally). Use Seed Vault Wallet on Seeker or install [Fake Wallet](https://docs.solanamobile.com/cli/device#device-install) on your Android emulator. |
| 2. Connect and sign | In [onboarding](app/src/app/onboarding.tsx), tap **Continue**. On a fresh emulator tap **Skip wallet**, choose **PIN** in Protection and save it. From the watchlist step tap **Back** twice. Tap **Connect wallet**, authorize the connection and sign the [binding message](app/src/onboarding/WalletStep.tsx). Continue to the watchlist and tap **Open market chat** to enter your room with [@scout](app/src/rooms/scout.ts). |
| 3. Post a price | Type `$JUP` in the [composer](app/src/components/thread/RoomComposer.tsx) or paste its mint. Choose the match for a ticker search and tap **Send token card**. Tap **Check token safety** for the [findings](app/src/scan/TokenSafety.tsx) then **Ask @scout** to draft a question in your room. |
| 4. Sign a call | Keep **Devnet** selected in [Settings](app/src/calls/CallNetworkSettings.tsx) and use a wallet with devnet SOL for the fee. On the card tap **Call it** → **Up** → **24h** → **Sign and post call**. Submit from the wallet. Once the [receipt](app/src/calls/CallReceipt.tsx) says **Call verified**, tap **Calls** in the room header to see it on the [leaderboard](app/src/calls/RoomLeaderboard.tsx). |

## What your room keeps

| What you do | What you get |
| --- | --- |
| **Share a token** | Enter a cashtag, mint or [supported market link](app/src/market/reference.ts). The [signed snapshot](app/src/model/token-card.ts) keeps the posting price and time. The [card](app/src/components/thread/TokenCard.tsx) shows the move since posting, 24h change, sparkline, liquidity, FDV, volume and top pool. |
| **Scan before you buy** | Scan a [token QR code](app/src/app/scan.tsx) or tap a token's safety link. Share a [verdict with reasons](app/src/market/safety/SafetyRoomActions.tsx) based on mint and freeze authority, honeypot flags, GT score, holder concentration, developer holdings, pool liquidity and age, launchpad graduation and buy/sell activity ([inputs](server/src/market/safety-data.ts), [rules](server/src/market/safety.ts)). |
| **Ask @scout** | The room's [market tools](server/src/agent/market-tools.ts) look up tokens, safety, historical prices, trending pools, screener results, wallet PnL and fiat rates. Scout can set a requested alert. It replies with [data cards](app/src/components/thread/ScoutResultCard.tsx) under [rules against trade advice](server/src/agent/scout.ts) and posts [call results and price moves](server/src/alerts/scout.ts) to the room. |
| **Call a move** | Pick up or down for 24h or 7d in the [call sheet](app/src/calls/CallSheet.tsx). The [server](server/src/calls/routes.ts) uses the finalized memo's block time to price the entry from a closed CoinGecko candle and [ranks callers by average resolved return](server/src/calls/score.ts). Tap **Calls** in the room and select a caller in the [leaderboard](app/src/calls/RoomLeaderboard.tsx) to see their receipts. |
| **Set an alert** | Pick a price level, percent move or liquidity drop in [Set alert](app/src/alerts/AlertSheet.tsx). The [server watcher](server/src/alerts/engine.ts) posts an alert receipt when the rule crosses its threshold. Tap a [phone notification](app/src/alerts/AlertDeliveryHost.tsx) to reopen the token. |
| **Share PnL** | Tap [Share my PnL](app/src/market/pnl/SharePnlButton.tsx) to post realized and unrealized PnL for your [signature-bound wallet](app/src/market/pnl/share.ts). Members can [check it against a new quote](app/src/market/pnl/PnlReceipt.tsx). |
| **Settle up** | Use [Settle up](app/src/components/thread/PaySheet.tsx) to enter an amount in INR, USD, EUR or a supported phone currency. Review the rate, quote time and network before approving the USDC payment. Split a bill in the same sheet and track [each share's payment](app/src/settle/SettleCard.tsx). |
| **Keep a watchlist** | Save a [room list](app/src/market/RoomWatchlist.tsx) or a [personal list](app/src/market/MarketScreen.tsx). Pin **Bond Markets watchlist** on the Android home screen for prices and 24h moves from the personal list ([widget](app/src/widget/WatchlistWidget.tsx)). |

## How Coingecko API is used

The [Android client](app/src/market/client.ts) reads from Bond's [authenticated `/v1/market/*` routes](server/src/market/routes.ts). The [server holds the Pro key and rate limits requests](server/src/market/client.ts). It [caches and coalesces reads](server/src/market/cache.ts) and passes normalized responses to the phone. Market views use the shared [attribution component](app/src/market/PoweredByCoingecko.tsx): [Powered by Coingecko API](https://www.coingecko.com/en/api/?utm_source=bond-markets&utm_medium=referral).

| Upstream endpoint or channel | Where it appears and why | Server code |
| --- | --- | --- |
| `/onchain/simple/networks/solana/token_price/{addresses}` | [Room cards](app/src/components/thread/TokenCard.tsx), [watchlists](app/src/market/use-watch-prices.ts), [widget](app/src/widget/prices.ts) and [call sheet](app/src/calls/CallSheet.tsx): batch quotes and 24h changes. The alert watcher uses price and liquidity from the same reader. | [Price reader](server/src/market/service.ts) · [Watch rules](server/src/alerts/engine.ts) |
| `/onchain/networks/solana/tokens/{mint}?include=top_pools` | [Token details](app/src/market/token-detail/TokenDetail.tsx) and [safety](app/src/scan/TokenSafety.tsx): mint metadata, liquidity, FDV, volume and top pool. That pool also supplies the call's entry and exit candles. | [Token reader](server/src/market/service.ts) · [Call pricing](server/src/market/history.ts) |
| `/onchain/networks/solana/tokens/{mint}/info` | [Token details](app/src/market/token-detail/TokenDetail.tsx) and [safety](app/src/market/safety/SafetyFindings.tsx): token metadata, authorities, GT score, holder distribution and graduation data. | [Service](server/src/market/service.ts) · [Safety facts](server/src/market/safety-data.ts) |
| `/onchain/networks/solana/tokens/{mint}/top_holders` | [Safety screen](app/src/market/safety/SafetyNumbers.tsx): shows the largest holder's share of supply. | [Service](server/src/market/service.ts) · [Holder mapping](server/src/market/safety-data.ts) |
| `/onchain/networks/solana/tokens/{mint}/ohlcv/{timeframe}` | [Token chart](app/src/market/token-detail/TokenChart.tsx) and [room sparklines](app/src/components/thread/TokenCard.tsx): chart candles and their closes. | [History reader](server/src/market/history.ts) |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | [Token chart](app/src/market/token-detail/TokenChart.tsx) fallback and [call receipts](app/src/calls/CallReceipt.tsx): price calls at the chain time and at maturity using closed 1, 5 or 15 minute candles. | [History reader](server/src/market/history.ts) · [Call scoring](server/src/calls/routes.ts) |
| `/onchain/networks/solana/tokens/{mint}/trades` | [Token details](app/src/market/token-detail/TokenDetail.tsx): recent trades and their USD amounts. | [Trade reader](server/src/market/trades.ts) |
| `/onchain/search/pools` | [Market search](app/src/market/MarketSearch.tsx) and [composer suggestions](app/src/components/thread/TokenSuggestions.tsx): resolve a name, ticker or pool to a Solana mint. | [Search reader](server/src/market/service.ts) |
| `/onchain/networks/solana/trending_pools` | [Discover](app/src/market/MarketDiscovery.tsx): show pools trending over the past hour. | [Discover service](server/src/market/discover.ts) |
| `/onchain/networks/solana/new_pools` | [Discover](app/src/market/MarketDiscovery.tsx): find newly created pools to open or share. | [Discover service](server/src/market/discover.ts) |
| `/onchain/pools/megafilter` | [Discover](app/src/market/MarketDiscovery.tsx): screen for liquid movers, fresh pools with liquidity or high volume. | [Screener presets](server/src/market/discover.ts) |
| `/rwas/list` | Discover → [Stocks on Solana](app/src/market/StocksOnSolana.tsx): list supported stocks and gold with quotes on Solana. | [Asset reader](server/src/market/stocks.ts) |
| `/rwas/{id}` | [Stocks on Solana](app/src/market/StocksOnSolana.tsx): match each asset to its Solana token mints. | [Asset reader](server/src/market/stocks.ts) |
| `/rwas/{id}/tickers` | [Stock cards](app/src/market/StockCard.tsx): show each matching DEX quote with its venue and last trade time. | [Ticker filter](server/src/market/stocks.ts) |
| `/derivatives/underlyings` | [Stock cards](app/src/market/StockCard.tsx): compare the token price with the reference price per share or troy ounce. Tap **Share quote** to post the comparison to a room. | [Reference price reader](server/src/market/stocks.ts) |
| `/onchain/wallets/{address}/pnl?networks=solana` | [Wallet PnL](app/src/market/pnl/WalletPnlScreen.tsx) and [room receipts](app/src/market/pnl/PnlReceipt.tsx): read realized and unrealized PnL and compare a shared snapshot with current data. | [Wallet reader](server/src/market/wallet-pnl.ts) |
| `/simple/price` | [Settle up](app/src/components/thread/PaySheet.tsx) and Scout's fiat tool: quote USDC in the chosen currency and show the rate time. | [Fiat reader](server/src/market/fiat.ts) · [Scout tools](server/src/agent/market-tools.ts) |
| `/ping` | Gateway `/healthz`: report whether CoinGecko Pro is reachable. | [Health probe](server/src/health.ts) |
| `OnchainSimpleTokenPrice` at `wss://stream.coingecko.com/v1` | [Personal watchlist](app/src/market/use-watch-prices.ts): receive live mint prices via Bond's server-sent events with REST polling as a fallback. | [Upstream subscription](server/src/market/stream.ts) · [SSE route](server/src/market/stream-routes.ts) |

## How Solana Mobile is used

| On the device | What happens |
| --- | --- |
| **Connect wallet** | The [MobileWalletProvider](app/src/components/app-providers.tsx) wraps the native app. [Mobile Wallet Adapter](app/src/solana/wallet.ts) opens the Android wallet for authorization and signing. |
| **Bind an identity** | A [wallet signature](app/src/solana/binding.ts) binds the Solana address to the phone's Ed25519 `did:key`. The [device key](app/src/identity/sign.ts) still signs room nodes. |
| **Sign a call** | The wallet signs a [memo transaction](app/src/calls/memo.ts) with `bond:call:v1:<hash>` for the [canonical call payload](app/src/calls/payload.ts). The server [checks finality, signer, memo and block time](server/src/calls/anchor.ts). |
| **Send USDC** | The phone builds an [SPL USDC transfer](app/src/solana/usdc.ts) for the [selected network and mint](app/src/solana/transaction-network.ts). The wallet signs it through MWA. The thread holds a [payment receipt](app/src/components/thread/MessageNode.tsx) with the transaction link. |
| **Verify my Seeker** | The [wallet screen](app/src/app/wallet/index.tsx) opens [Sign In with Solana](app/src/seeker/VerifySeeker.tsx) via MWA. The server [verifies the challenge](server/src/seeker/route.ts) and [reads the wallet's Seeker Genesis Token on mainnet](server/src/seeker/mainnet.ts). The signed proof enables a [Seeker badge](app/src/seeker/SeekerBadge.tsx) and [one ranking identity per verified mint](server/src/calls/score.ts). Open **View room rank** on a verified Seeker's call. |
| **Connect with Seeker** | On Seeker hardware, the [native Seeker Connect button](app/src/seeker/connect.tsx) connects directly to the device's wallet from [Wallet](app/src/solana/WalletConnectButton.tsx). |
| **Check SKR** | [Market](app/src/market/SkrMarketCard.tsx) shows the SKR quote. [Wallet](app/src/solana/skr.ts) reads the wallet's mainnet balance. [Room routes](server/src/rooms/routes.ts) use SKR holdings for holder badges and holder-only rooms. |
| **Glance or tap** | The [home-screen widget](app/src/widget/register.android.ts) refreshes the personal watchlist through Bond. [Android background work](app/src/alerts/background.ts) checks the signed alert inbox. A [local notification](app/src/alerts/notifications.ts) opens the token through a [deep link](app/src/alerts/links.ts). |

The Android release uses the [native package configuration](app/app.json) and [release signing plugin](app/plugins/withReleaseSigning.js). The [release guide](docs/DAPP-STORE.md) shows how to build the APK and match its signing certificate to the gateway's [Digital Asset Links](server/src/index.ts).

## Built for Long Tail from 1 December

[Bond](NOTICE) already had signed group chat, a device identity, MWA wallet binding, in-room devnet USDC and an agent runtime. Bond Markets packages that foundation in the native [Solana Mobile Expo Web3.js Minimal template](https://templates.solanamobile.com/templates/mobile/expo-web3js-minimal). The new market features live here:

| New in Bond Markets | Code |
| --- | --- |
| Token references and signed price/safety cards, QR token checks and full token details | [Composer](app/src/components/thread/RoomComposer.tsx) · [Token detail](app/src/market/token-detail/TokenDetail.tsx) · [Safety scan](app/src/scan/TokenSafety.tsx) |
| Market API with price streams and tokenized asset quotes plus @scout's data-backed answers | [Market gateway](server/src/market/http.ts) · [Asset quotes](server/src/market/stocks.ts) · [Scout tools](server/src/agent/market-tools.ts) |
| Market calls with on-chain time, scoring and room rank | [Call signer](app/src/calls/sign-call.ts) · [Verification and scoring routes](server/src/calls/routes.ts) |
| Alert rules and phone delivery, wallet PnL receipts and fiat bill splits | [Alert engine](server/src/alerts/engine.ts) · [Notification delivery](app/src/alerts/AlertDeliveryHost.tsx) · [PnL share](app/src/market/pnl/share.ts) · [Bill ledger](app/src/settle/ledger.ts) |
| Market onboarding, Discover, room and personal watchlists, home-screen pricing and QR/link invites | [Onboarding](app/src/app/onboarding.tsx) · [Discover](app/src/market/MarketDiscovery.tsx) · [Watchlists](app/src/market/MarketScreen.tsx) · [Widget tasks](app/src/widget/tasks.ts) · [Invites](app/src/rooms/InviteSheet.tsx) |
| Seeker Connect, Genesis Token attestations and SKR market and room views | [Seeker Connect](app/src/seeker/connect.tsx) · [Attestation](server/src/seeker/route.ts) · [SKR card](app/src/market/SkrMarketCard.tsx) · [Holder checks](server/src/rooms/skr.ts) |

## What runs where

| Mode | What to expect |
| --- | --- |
| **Live app and server** | [Device-signed room nodes](app/src/model/factory.ts) sync through [room WebSockets](server/src/sync.ts). The [market gateway](server/src/market/client.ts) reads CoinGecko Pro with the configured key. |
| **Transaction network** | Call memos and personal USDC payments [default to devnet](app/src/solana/transaction-network.ts). Switching them to mainnet requires confirmation in [Settings → Transaction network](app/src/calls/CallNetworkSettings.tsx). Receipts open in the [explorer for the selected cluster](app/src/solana/explorer.ts). |
| **Mainnet data** | Solana market and PnL data come from [CoinGecko](server/src/market/routes.ts). The server checks [Genesis Token ownership](server/src/seeker/mainnet.ts) and [SKR holdings](server/src/rooms/skr.ts) through mainnet RPC. |
| **Test mode** | Fake Wallet is an Android test wallet for the MWA prompts. The test suites use [recorded CoinGecko responses](server/test/fixtures/coingecko/INDEX.md) and [route contracts](server/test/contracts/market-token.json) with test doubles for upstream requests. |

## Run locally

Use Node.js 22 and an [Android SDK with an emulator or attached device](https://docs.solanamobile.com/get-started/development-setup).

1. In `server/`, copy [`.env.example`](server/.env.example) to `.env`. Set `PORT=8080`, `DATA_DIR=./data` and `SYNC_ALLOW_MISSING_ORIGIN=1` for native room sync over the local connection. Add your CoinGecko Pro Analyst key as `COINGECKO_API_KEY` and set a stable random `SESSION_SECRET`. For [Scout replies](server/src/agent/loop.ts), set the model provider and its server-side key. For [Seeker sign-in](server/src/seeker/siws.ts), set `IDENTITY_DOMAIN` to the hostname of the app identity URI.

   ```sh
   cd server
   npm ci
   npm run dev
   ```

2. In a second terminal at the repository root, copy the [app `.env.example`](app/.env.example) to `app/.env`. It points at `http://localhost:8080/v1`. Run the native Android app:

   ```sh
   cd app
   npm ci
   adb reverse tcp:8080 tcp:8080
   npx expo run:android
   ```

For a standalone build, set `EXPO_PUBLIC_BOND_GATEWAY` to your HTTPS gateway ending in `/v1` and set `EXPO_PUBLIC_APP_IDENTITY_URI` to the HTTPS identity URL ([client config](app/src/bridge/net.ts), [wallet identity](app/src/constants/app-identity.ts)). See [server deployment](docs/DEPLOY.md) and the [Android guide](app/README.md).

## Architecture

```mermaid
flowchart LR
    App["Native Android app"] -->|"Use device key and store signed nodes"| Store["SecureStore and SQLite"]
    App <-->|"Device session, HTTPS, SSE and room WebSocket"| Gateway["Fastify gateway"]
    App -->|"MWA or Seeker Connect"| Wallet["Android wallet"]
    Wallet -->|"Memo and SPL USDC by default"| Devnet["Solana devnet"]
    Gateway -->|"Check memo and block time"| Devnet
    Wallet -->|"Optional mainnet calls and personal USDC"| Mainnet["Solana mainnet"]
    Gateway -->|"Check mainnet calls and read SGT and SKR ownership"| Mainnet
    Gateway -->|"Cached REST and price WebSocket"| Gecko["CoinGecko Pro"]
    Gateway --> Scout["Scout and alert workers"]
    Android["Widget and background alert task"] -->|"Watch prices and alert inbox"| Gateway
```

[Key storage](app/src/identity/storage.ts) · [Room storage](app/src/store/sqlite.ts) · [Gateway routes](server/src/index.ts) · [Room sync](server/src/sync.ts) · [Market client](server/src/market/client.ts) · [Agent loop](server/src/agent/loop.ts)

## Verification

| Suite | Tests passed | Run from the repository root |
| --- | ---: | --- |
| [Android app](app/package.json) | **947** in 89 suites | `cd app && npx jest --ci --silent --maxWorkers=4` |
| [Fastify server](server/package.json) | **293** | `cd server && npm test` |

The gate also runs app and server type checks, Expo lint, native Android prebuild and an Android bundle scan for credential markers.

[14 of 14 Android device checks](docs/evidence/device-e2e/README.md) passed on Android 15 with recorded CoinGecko responses and Mobile Wallet Adapter through Fake Wallet. The [room story test](app/e2e/room-story.test.ts) uses a fixture gateway and simulated chain responses to verify call scoring, alerts, wallet PnL and a fiat payment receipt across two device identities.

[Security model and tests](SECURITY.md) · [Three-minute demo script](docs/submission/DEMO.md)

[CoinGecko endpoint reference](https://docs.coingecko.com/reference/endpoint-overview) · [Solana Mobile quickstart](https://docs.solanamobile.com/get-started/react-native/quickstart) · [Seeker Connect](https://docs.solanamobile.com/solana-mobile-stack/seeker-connect) · [License](LICENSE) · [Notices](NOTICE)
