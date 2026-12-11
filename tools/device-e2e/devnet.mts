// Optional device evidence. These reads contain only public chain data.
export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const endpoint = 'https://api.devnet.solana.com';
const publicFetch = globalThis.fetch;

async function read(method: 'getGenesisHash' | 'getLatestBlockhash' | 'isBlockhashValid', params: unknown[]) {
  const response = await publicFetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error(`Devnet read ${method}: HTTP ${response.status}`);
  const reply = await response.json();
  if (reply.id !== 1 || reply.jsonrpc !== '2.0' || reply.error) throw Error(`Devnet read failed: ${method}`);
  return reply.result;
}

export async function latestDevnetBlockhash() {
  const [genesis, latest] = await Promise.all([
    read('getGenesisHash', []), read('getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ]);
  if (genesis !== DEVNET_GENESIS || !Number.isSafeInteger(latest?.context?.slot) ||
      !Number.isSafeInteger(latest?.value?.lastValidBlockHeight) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(latest?.value?.blockhash)) {
    throw Error('Unexpected devnet blockhash response');
  }
  return latest;
}

export async function checkDevnetBlockhash(blockhash: string, slot: number) {
  const result = await read('isBlockhashValid', [blockhash, { commitment: 'confirmed', minContextSlot: slot }]);
  if (!Number.isSafeInteger(result?.context?.slot) || result.context.slot < slot || typeof result.value !== 'boolean') {
    throw Error('Unexpected devnet validity response');
  }
  return { rpc: endpoint, genesis: DEVNET_GENESIS, slot, checkedAtSlot: result.context.slot, valid: result.value };
}
