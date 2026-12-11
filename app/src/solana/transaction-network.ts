import { USDC_DEVNET_MINT, USDC_MAINNET_MINT } from "./usdc-amount";

export const TRANSACTION_CLUSTERS = ["devnet", "mainnet-beta"] as const;
export type TransactionCluster = typeof TRANSACTION_CLUSTERS[number];
export const DEFAULT_TRANSACTION_CLUSTER = "devnet" as const;

export function isTransactionCluster(value: unknown): value is TransactionCluster {
  return value === "devnet" || value === "mainnet-beta";
}

export function transactionClusterLabel(cluster: TransactionCluster): string {
  return cluster === "mainnet-beta" ? "Mainnet" : "Devnet";
}

export function usdcMintForCluster(cluster: TransactionCluster): string {
  return cluster === "mainnet-beta" ? USDC_MAINNET_MINT : USDC_DEVNET_MINT;
}

export function walletChainForCluster(cluster: TransactionCluster) {
  return cluster === "mainnet-beta" ? "solana:mainnet" : "solana:devnet";
}
