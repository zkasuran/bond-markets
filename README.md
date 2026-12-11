# Bond Markets

The Seeker group chat where every price, call and PnL comes with a receipt.

Work in progress for the Long Tail hackathon (Seeker Mobile Apps track). The app lives in
`app/` (Expo, started from the official Solana Mobile template) and the backend in
`server/` (Fastify).

## Develop

```bash
cd server && npm ci && npm test
cd app && npm ci && npm test && npx tsc --noEmit
```
