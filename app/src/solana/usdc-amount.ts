// Pure USDC amounts shared by the transfer builder and room receipts.
export const USDC_DEVNET_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const USDC_MAINNET_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;
export const MAX_U64 = 18_446_744_073_709_551_615n;
export const MAX_AMOUNT_INPUT_LEN = 32;

export function toBaseUnits(uiAmount: number | string, decimals = USDC_DECIMALS): bigint {
  if (typeof uiAmount === "number" && !Number.isFinite(uiAmount)) {
    throw new Error("Amount must be a finite number");
  }
  const s = typeof uiAmount === "number" ? uiAmount.toString() : uiAmount.trim();
  if (s.length > MAX_AMOUNT_INPUT_LEN) throw new Error("Amount is too long");
  if (/[eE]/.test(s)) throw new Error("Pass very small or very large amounts as a decimal string, not a number");
  if (s === "" || s === "." || !/^\d*(\.\d*)?$/.test(s)) throw new Error(`Invalid amount: ${uiAmount}`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`Amount has more than ${decimals} decimal places`);
  const base = BigInt((whole || "0") + frac.padEnd(decimals, "0"));
  if (base > MAX_U64) throw new Error("Amount exceeds the maximum supported value");
  return base;
}

export function fromBaseUnits(base: bigint | number | string, decimals = USDC_DECIMALS): string {
  const b = BigInt(base);
  const negative = b < 0n;
  const abs = (negative ? -b : b).toString().padStart(decimals + 1, "0");
  const whole = abs.slice(0, abs.length - decimals);
  const frac = abs.slice(abs.length - decimals).replace(/0+$/, "");
  const out = frac ? `${whole}.${frac}` : whole;
  return negative ? `-${out}` : out;
}
