import { solanaAddressToPublicKey } from "../identity/keys";

export type TokenReference =
  | { kind: "symbol"; symbol: string }
  | { kind: "mint"; address: string }
  | { kind: "pool"; address: string };

const MAX_REFERENCE_TEXT_LENGTH = 16_384;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CASHTAG = /^\$([a-z][a-z0-9]{0,15})$/i;
// Consume entire links before looking for words so an address in an unrelated URL
// cannot be mistaken for a bare mint. The second branch handles pasted links without https://.
const CANDIDATE = /[a-z][a-z\d+.-]*:\/\/[^\s<>"'`()\[\]{}]+|(?:[a-z\d-]{1,63}\.)+[a-z]{2,63}\/[^\s<>"'`()\[\]{}]+|[$\p{L}\p{N}_]+/giu;
const LINK = /^(?:https?:\/\/)?(?:www\.)?([a-z.-]+)(\/[^?#\\]*)(?:\?([^#\\]*))?(?:#[^\\]*)?$/i;

/** An address is 32 decoded bytes. Only a market lookup can confirm it is a mint. */
export function isSolanaAddress(value: unknown): value is string {
  if (typeof value !== "string" || !ADDRESS.test(value) || value !== value.trim()) return false;
  try {
    solanaAddressToPublicKey(value);
    return true;
  } catch {
    return false;
  }
}

type TokenLink = Exclude<TokenReference, { kind: "symbol" }>;

function addressReference(kind: "mint" | "pool", address: string): TokenLink | null {
  return isSolanaAddress(address) ? { kind, address } : null;
}

/** Interpret one complete share link. A scan must not extract links from surrounding text. */
export function parseTokenLink(candidate: string): TokenLink | null {
  // React Native's URL implementation is partial. Match only the share-link forms we use.
  const match = LINK.exec(candidate);
  if (!match) return null;
  const [, hostname, path, query] = match;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(query);
  } catch {
    return null; // React Native rejects malformed percent escapes.
  }
  if (params.getAll("cluster").some((value) => !/^mainnet(?:-beta)?$/i.test(value))) return null;
  const [first, second, third, ...rest] = path.replace(/\/$/, "").slice(1).split("/");
  if (rest.length > 0 || !second) return null;

  switch (hostname.toLowerCase()) {
    case "geckoterminal.com":
      if (first !== "solana" || !third) return null;
      if (second === "pools") return addressReference("pool", third);
      if (second === "tokens") return addressReference("mint", third);
      return null;
    case "dexscreener.com":
      return first === "solana" && third === undefined ? addressReference("pool", second) : null;
    case "pump.fun":
      return first === "coin" && third === undefined ? addressReference("mint", second) : null;
    case "jup.ag": {
      if (third !== undefined) return null;
      if (first === "tokens") return addressReference("mint", second);
      const output = /^[a-z\d]+-([a-z\d]+)$/i.exec(second)?.[1];
      return first === "swap" && output ? addressReference("mint", output) : null;
    }
    case "birdeye.so": {
      if (params.getAll("chain").some((value) => !/^solana$/i.test(value))) return null;
      if (first === "solana" && second === "token" && third) return addressReference("mint", third);
      return first === "token" && third === undefined ? addressReference("mint", second) : null;
    }
    case "solscan.io":
      return first === "token" && third === undefined ? addressReference("mint", second) : null;
    default:
      return null;
  }
}

/** Find distinct references in the order they appear in pasted text or a message. */
export function parseTokenReferences(text: string): TokenReference[] {
  const found = new Map<string, TokenReference>();
  for (const match of text.slice(0, MAX_REFERENCE_TEXT_LENGTH).matchAll(CANDIDATE)) {
    const [candidate] = match;
    const before = text[match.index - 1] ?? "";
    const after = text[match.index + candidate.length] ?? "";
    if (/[\p{L}\p{N}_@/.$=+\-]/u.test(before) || /[\p{L}\p{N}_@/]/u.test(after)) continue;

    const symbol = CASHTAG.exec(candidate)?.[1].toUpperCase();
    const reference: TokenReference | null = symbol
      ? { kind: "symbol", symbol }
      : candidate.includes("/") ? parseTokenLink(candidate.replace(/[.,;:!?]+$/, "")) : addressReference("mint", candidate);
    if (!reference) continue;
    const key = reference.kind === "symbol" ? reference.symbol : `${reference.kind}:${reference.address}`;
    if (!found.has(key)) found.set(key, reference);
  }
  return [...found.values()];
}
