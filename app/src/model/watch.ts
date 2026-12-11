import { isSolanaAddress } from "../market/reference";

export interface WatchedToken {
  address: string;
  symbol?: string;
}

export type WatchPayload = ({ action: "add" } & WatchedToken) | { action: "remove"; address: string };

const MAX_SYMBOL_LENGTH = 32;

export function watchSymbol(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_SYMBOL_LENGTH || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return;
  return value.trim() || undefined;
}

export function isWatchPayload(value: unknown): value is WatchPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { action, address, symbol } = value as Record<string, unknown>;
  if (!isSolanaAddress(address)) return false;
  if (action === "remove") return symbol === undefined;
  return action === "add" && (symbol === undefined || (typeof symbol === "string" && watchSymbol(symbol) === symbol));
}
