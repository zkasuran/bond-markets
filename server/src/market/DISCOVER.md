# Discover API

The four secured routes share the [market response envelope](types.ts). Prices and changes are decimal strings. The [recorded response contracts](../../test/contracts) give mobile callers the full shapes.

`GET /v1/market/trending` shows Solana pools ranked by Coingecko's one-hour trending measure. `GET /v1/market/new` shows the newest pools first. Each list fetches page one with `include=base_token` and caches it for 60 seconds. Pool age is measured at the snapshot. The safety hint flags liquidity below $10,000 or a pool under 24 hours old, with low liquidity shown first.

## Screener presets

`GET /v1/market/screen?preset=...` uses [Coingecko's pool megafilter](https://docs.coingecko.com/reference/pools-megafilter). Every preset requests `networks=solana` and `include=base_token`. Bond accepts the preset name and supplies all upstream parameters.

| Preset | What it shows | Fixed parameters |
| --- | --- | --- |
| `liquid_movers` | 24-hour gainers at +5% or higher with at least $100,000 liquidity | `sort=h24_price_change_percentage_desc`, `reserve_in_usd_min=100000`, `price_change_percentage_min=5`, `price_change_percentage_duration=24h` |
| `fresh_but_liquid` | Newest pools aged up to 24 hours with at least $25,000 liquidity | `sort=pool_created_at_desc`, `reserve_in_usd_min=25000`, `pool_created_hour_max=24` |
| `big_volume` | Highest 24-hour volume with at least $100,000 liquidity | `sort=h24_volume_usd_desc`, `reserve_in_usd_min=100000` |

## Stocks on Solana

`GET /v1/market/stocks` checks Coingecko's RWA catalog for Apple, Nvidia, Tesla and Gold. It uses RWA detail with `tokens=true` for canonical Solana mints. A listing includes tickers from Solana DEXes whose base matches the token's mint. Each market shows the ticker's converted USD price and last trade time. Gold markets use one-troy-ounce tokens from [Paxos](https://paxos.com/blog/bringing-paxg-to-solana) and [USDT0](https://usdt0.to/ecosystem/solana).

The reference comes from [`/derivatives/underlyings`](https://docs.coingecko.com/reference/derivatives-underlyings) in one batch. When `referencePriceUsd` is present, premium or discount is `(priceUsd / referencePriceUsd - 1) * 100`. The entire snapshot is cached for ten minutes.

The stock contract uses the 12:05 to 12:30 UTC Analyst fixtures and public catalog and token fields captured at 13:12:35 UTC on 11 December 2026. Reference-join tests use specified quotes to check filtering and price selection.
