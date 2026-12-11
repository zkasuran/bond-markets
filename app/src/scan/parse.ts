import { isSolanaAddress, parseTokenLink } from "../market/reference";
import { parseInviteLink, type RoomInviteLink } from "../rooms/invite-links";
import { SOL_DECIMALS, USDC_DECIMALS, USDC_DEVNET_MINT, USDC_MAINNET_MINT } from "../solana/config";
import { MAX_AMOUNT_INPUT_LEN, toBaseUnits } from "../solana/usdc";

export interface TransferRequest {
  kind: "pay";
  recipient: string;
  amount?: string;
  splToken?: string;
  label?: string;
  message?: string;
}

export type ScanResult =
  | TransferRequest
  | ({ kind: "invite" } & RoomInviteLink)
  | { kind: "address" | "mint" | "pool"; address: string };

const MAX_QR_LENGTH = 3_072;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
const TRANSFER_FIELDS = new Set(["amount", "spl-token", "label", "message"]);

function transferRequest(text: string): TransferRequest | null {
  const match = /^solana:([^?#]+)(?:\?([^#]+))?$/i.exec(text);
  if (!match || !isSolanaAddress(match[1])) return null;
  const recipient = match[1];
  const fields = new Map<string, string>();
  for (const field of match[2]?.split("&") ?? []) {
    const equals = field.indexOf("=");
    const name = field.slice(0, equals);
    if (equals < 1 || !TRANSFER_FIELDS.has(name) || fields.has(name)) return null;
    fields.set(name, decodeURIComponent(field.slice(equals + 1).replace(/\+/g, " ")));
  }

  const splToken = fields.get("spl-token");
  if (splToken !== undefined && !isSolanaAddress(splToken)) return null;
  const amount = fields.get("amount");
  if (amount !== undefined) {
    if (amount.length > MAX_AMOUNT_INPUT_LEN || !/^\d+(?:\.\d+)?$/.test(amount)) return null;
    if (!splToken) toBaseUnits(amount, SOL_DECIMALS);
    if (splToken === USDC_DEVNET_MINT || splToken === USDC_MAINNET_MINT) toBaseUnits(amount, USDC_DECIMALS);
  }

  const label = fields.get("label");
  const message = fields.get("message");
  if ((label?.length ?? 0) > 128 || (message?.length ?? 0) > 512) return null;
  return { kind: "pay", recipient, amount, splToken, label, message };
}

/** Only return local actions. A scanned URL is never fetched or opened by the OS. */
export function parseScan(raw: unknown): ScanResult | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_QR_LENGTH || /[\s\\<>"`]/u.test(raw)) return null;
  try {
    if (UNSAFE_TEXT.test(decodeURIComponent(raw))) return null;
    if (/^solana:/i.test(raw)) return transferRequest(raw);
    if (isSolanaAddress(raw)) return { kind: "address", address: raw };
    const reference = parseTokenLink(raw);
    if (reference) return reference;
    const invite = parseInviteLink(raw);
    return invite ? { kind: "invite", ...invite } : null;
  } catch {
    // Malformed percent encoding or an amount that cannot fit the requested asset.
    return null;
  }
}
