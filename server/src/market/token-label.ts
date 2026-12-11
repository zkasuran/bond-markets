/** Stable mint identities. Other tokens are identified by mint until their card loads. */
export const KNOWN_MINTS: Readonly<Record<string, string>> = {
  SOL: "So11111111111111111111111111111111111111112",
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  SKR: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
};

const symbols = new Map(Object.entries(KNOWN_MINTS).map(([symbol, address]) => [address, symbol]));

export function shortAddress(address: string) {
  return `${address.slice(0, 5)}…${address.slice(-4)}`;
}

export function tokenLabel(address: string) {
  return symbols.get(address) ?? shortAddress(address);
}
