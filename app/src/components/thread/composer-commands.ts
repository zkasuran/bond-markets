import { isSolanaAddress, parseTokenLink, type TokenReference } from "../../market/reference";
import { currencyDigits, fiatMinorUnits, splitCurrencies } from "../../settle/fiat";

export type ComposerCommand =
  | { kind: "price" | "safety"; token: TokenReference }
  | { kind: "call"; token: TokenReference; direction: "up" | "down"; horizon: "24h" | "7d" }
  | { kind: "alert"; token: TokenReference; side: "above" | "below"; price: string }
  | { kind: "split"; amount: string; currency: string }
  | { kind: "pnl" };

const usage = {
  price: "/price <token>",
  safety: "/safety <token>",
  call: "/call <token> up|down 24h|7d",
  alert: "/alert <token> above|below <price>",
  split: "/split <amount> <currency>",
  pnl: "/pnl",
};

function commandToken(raw: string): TokenReference | null {
  if (isSolanaAddress(raw)) return { kind: "mint", address: raw };
  const symbol = /^\$?([a-z][a-z0-9]{0,15})$/i.exec(raw)?.[1];
  return symbol ? { kind: "symbol", symbol: symbol.toUpperCase() } : parseTokenLink(raw);
}

function positiveDecimal(raw: string): string | null {
  const value = raw.replace(/^\./, "0.");
  return value.length <= 256 && /^\d+(?:\.\d+)?$/.test(value) && /[1-9]/.test(value) ? value : null;
}

/** Only a slash verb at the start of a draft is a command. Its arguments are whole fields. */
export function parseComposerCommand(text: string, phoneCurrency?: string | null): ComposerCommand | { kind: "invalid"; hint: string } | null {
  const body = text.trim();
  if (!/^\/(?:[a-z]+)?(?:\s|$)/i.test(body)) return null;
  const help = { kind: "invalid", hint: "Commands: /price, /safety, /call, /alert, /split and /pnl." } as const;
  if (body.length > 2048) return help;
  const [verb, ...args] = body.split(/\s+/);
  const name = verb.slice(1).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(usage, name)) return help;
  const invalid = { kind: "invalid", hint: `Use ${usage[name as keyof typeof usage]}` } as const;
  if (/[\r\n\u2028\u2029]/.test(body)) return invalid;
  if (name === "pnl") return args.length === 0 ? { kind: "pnl" } : invalid;
  if (name === "split") {
    const amount = args[0];
    const currency = args[1]?.toUpperCase();
    if (args.length !== 2 || !splitCurrencies(phoneCurrency).includes(currency)) return invalid;
    try {
      fiatMinorUnits(amount, currencyDigits(currency));
      return { kind: "split", amount, currency };
    } catch {
      return invalid;
    }
  }

  const token = commandToken(args[0] ?? "");
  if (!token) return invalid;
  if (name === "price" || name === "safety") return args.length === 1 ? { kind: name, token } : invalid;
  if (args.length !== 3) return invalid;
  const choice = args[1].toLowerCase();
  if (name === "call") {
    const horizon = args[2].toLowerCase();
    return (choice === "up" || choice === "down") && (horizon === "24h" || horizon === "7d")
      ? { kind: "call", token, direction: choice, horizon } : invalid;
  }
  const price = positiveDecimal(args[2]);
  return (choice === "above" || choice === "below") && price ? { kind: "alert", token, side: choice, price } : invalid;
}

/** Like @mentions, completion applies to the word being typed at the end of the draft. */
export function cashtagQuery(text: string): string | null {
  return /(?:^|\s)\$([a-z][a-z0-9]{0,15}|)$/i.exec(text)?.[1].toUpperCase() ?? null;
}
