# Recorded Coingecko responses

Real responses from the Coingecko Pro API (Analyst plan), recorded on 11 December 2026 between 12:05 and 12:30 UTC.
Base URL `https://pro-api.coingecko.com/api/v3`. Large lists are trimmed to their first entries; nothing else is
edited. Tests serve these files from a fake upstream. They never call the network.

Tokens: JUP `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`, BONK `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`,
SKR `SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3`, SOL `So11111111111111111111111111111111111111112`,
USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` and a pump.fun token launched minutes before the recording,
BADDIE `BDBqZm2Zya8nBFYCyHGK96dPXw8WQZ2aiUJgH7qjpump` ("fresh").

| File | Endpoint |
| --- | --- |
| `simple_token_price` | `/onchain/simple/networks/solana/token_price/{SOL,USDC,JUP,BONK,SKR}` with 24h change, market cap, 24h volume and reserve |
| `multi_tokens` | `/onchain/networks/solana/tokens/multi/{JUP,BONK,SKR}` |
| `token_{jup,bonk,skr,fresh}` | `/onchain/networks/solana/tokens/{a}?include=top_pools` |
| `token_info_{jup,bonk,skr,fresh}` | `/onchain/networks/solana/tokens/{a}/info`: GT score and its parts, mint and freeze authority, honeypot flag, holders, developer holding, launchpad progress |
| `top_holders_{jup,bonk,skr}` | `/onchain/networks/solana/tokens/{a}/top_holders` |
| `holders_chart_{jup,bonk,skr}` | `/onchain/networks/solana/tokens/{a}/holders_chart?days=7` |
| `token_pools_{jup,bonk,skr}` | `/onchain/networks/solana/tokens/{a}/pools` (first 10) |
| `token_ohlcv_hour_{jup,bonk,skr}` | `/onchain/networks/solana/tokens/{a}/ohlcv/hour?aggregate=1&limit=48` |
| `token_ohlcv_minute_jup` | `/onchain/networks/solana/tokens/{JUP}/ohlcv/minute?aggregate=1&limit=60` |
| `token_ohlcv_minute_jup_before` | the same with `limit=5&before_timestamp` six hours before the recording |
| `token_ohlcv_day_jup` | `/onchain/networks/solana/tokens/{JUP}/ohlcv/day?limit=30` |
| `token_trades_{jup,bonk,skr}` | `/onchain/networks/solana/tokens/{a}/trades` (first 40) |
| `top_traders_{jup,skr}` | `/onchain/networks/solana/tokens/{a}/top_traders` (first 15) |
| `pool_{jup,bonk,skr}` | `/onchain/networks/solana/pools/{top pool}?include=base_token,quote_token,dex` |
| `pool_ohlcv_hour_*`, `pool_ohlcv_minute_*` | `/pools/{p}/ohlcv/hour?aggregate=1&limit=48` and `/pools/{p}/ohlcv/minute?aggregate=15&limit=96` |
| `pool_trades_*` | `/onchain/networks/solana/pools/{p}/trades` (first 40) |
| `trending_pools` | `/onchain/networks/solana/trending_pools?include=base_token&duration=1h` (first 10) |
| `new_pools` | `/onchain/networks/solana/new_pools?include=base_token` (first 10) |
| `megafilter` | `/onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=100000` (first 10) |
| `search_pools_{jup,bonk}` | `/onchain/search/pools?query={q}&network=solana` (first 10) |
| `search_coins_jupiter` | `/search?query=jupiter` |
| `simple_price_fiat` | `/simple/price?ids=solana,bitcoin,usd-coin,jupiter-exchange-solana&vs_currencies=usd,inr,eur,gbp,jpy` |
| `exchange_rates` | `/exchange_rates` |
| `coin_market_chart_sol_1d` | `/coins/solana/market_chart?vs_currency=usd&days=1` (every 4th point) |
| `coins_markets_solana_eco` | `/coins/markets?vs_currency=usd&category=solana-ecosystem&sparkline=true` (first 8) |
| `wallet_pnl_sample0`, `wallet_pnl_sample1` | `/onchain/wallets/{a}/pnl?networks=solana` for two public top traders of SKR listed by `top_traders_skr` (first 15 token rows) |
| `rwas_list` | `/rwas/list` (first 120) |
| `rwa_aapl`, `rwa_xau` | `/rwas/apple`, `/rwas/gold` |
| `rwa_tickers_aapl`, `rwa_tickers_xau` | `/rwas/{id}/tickers`: the Solana markets first (Raydium and others), then 4 others |
