import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { base58Decode, base58Encode, verifyEd25519 } from '../../server/src/agent/skills.ts';
import { AlertEngine } from '../../server/src/alerts/engine.ts';
import { callMemo, callSchema, MEMO_PROGRAM } from '../../server/src/calls/spec.ts';
import { buildApp } from '../../server/src/index.ts';
import { CoingeckoClient } from '../../server/src/market/client.ts';
import { publishRoomNode } from '../../server/src/sync.ts';
import { recordedFeed } from '../../server/test/helpers/alerts.ts';
import { COINGECKO_MINTS, createFakeCoingecko } from '../../server/test/helpers/fake-coingecko.ts';
import { checkDevnetBlockhash, DEVNET_GENESIS, latestDevnetBlockhash } from './devnet.mts';

// The launcher gives the server a new working directory and a clean environment.
const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { PublicKey, Transaction, TransactionInstruction } = requireFromServer('@solana/web3.js');
let latest = { context: { slot: 1 }, value: { blockhash: base58Encode(randomBytes(32)), lastValidBlockHeight: 151 } };
const readDevnet = process.env.DEVICE_READ_DEVNET === '1';
const fixtureRpc = 'https://device-rpc.invalid';
process.env.SOLANA_DEVNET_RPC = fixtureRpc;
async function rpc({ id, method }: { id: string | number; method: string }) {
  if (readDevnet && method === 'getLatestBlockhash') latest = await latestDevnetBlockhash();
  const results: Record<string, unknown> = {
    getLatestBlockhash: latest,
    getGenesisHash: DEVNET_GENESIS,
    getSignatureStatuses: { context: { slot: 1 }, value: [null] },
  };
  return Object.hasOwn(results, method) ? { jsonrpc: '2.0', id, result: results[method] }
    : { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method unavailable in the device fixture' } };
}
globalThis.fetch = async (url, init) => {
  if (String(url) !== fixtureRpc || typeof init?.body !== 'string') throw Error('External upstream is disabled');
  return Response.json(await rpc(JSON.parse(init.body)));
};

const fake = createFakeCoingecko();
const client = new CoingeckoClient({ fetch: fake.fetch, apiKey: randomUUID() });
const feed = recordedFeed();
feed.advance(Date.now() - 60_000 - feed.now());
const alerts = new AlertEngine({
  prices: feed.market.prices, now: feed.now, intervalMs: 2_147_483_647,
  publish(room, node) {
    publishRoomNode(room, node);
    writeFileSync('fired.json', JSON.stringify({ room, id: node.id, ...node.payload }));
  },
});
const app = await buildApp({ market: { client, stream: { apiKey: '' } }, alerts });
app.post('/device-rpc', { bodyLimit: 2048 }, async (req) => rpc(req.body as Parameters<typeof rpc>[0]));

// Independently verify what the phone posted. Fake Wallet signs the memo but its
// "Simulate submitted" action never broadcasts it. The RPC above reports no slot.
app.addHook('preHandler', async (req) => {
  if (req.routeOptions.url !== '/v1/calls/verify' || req.method !== 'POST' || existsSync('signed-call.json')) return;
  const body = req.body as { call?: unknown; signature?: string; cluster?: string };
  const parsed = callSchema.safeParse(body.call);
  if (!parsed.success || body.cluster !== 'devnet' || typeof body.signature !== 'string') return;
  const call = parsed.data;
  if (req.principal?.kind !== 'device' || call.did !== req.principal.did) return;
  const payer = new PublicKey(call.caller);
  const { blockhash, lastValidBlockHeight } = latest.value;
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM), keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from(callMemo(call)),
  }));
  const message = tx.serializeMessage();
  if (verifyEd25519(message, base58Decode(body.signature), payer.toBytes())) {
    const devnet = readDevnet ? { ...await checkDevnetBlockhash(blockhash, latest.context.slot), lastValidBlockHeight } : null;
    writeFileSync('signed-call.json', JSON.stringify({ call, blockhash, devnet, signature: body.signature, message: message.toString('base64') }));
  }
});

const url = await app.listen({ host: '127.0.0.1', port: 0 });
writeFileSync('listening', url);
const input = createInterface({ input: process.stdin });
try {
  for await (const command of input) {
    if (command === 'stop') break;
    if (command !== 'cross') throw Error('Unknown fixture command');
    await alerts.evaluate();
    feed.advance(60_000);
    feed.prices[COINGECKO_MINTS.jup] = feed.high;
    await alerts.evaluate();
  }
} finally {
  input.close();
  await app.close();
}
