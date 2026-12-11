// The SKR touchpoint is read-only, so it is verified the same way the USDC and swap readers
// are: @solana/web3.js and @solana/spl-token are mocked so no native build loads. The price
// quote is a mocked fetch. What matters is the shape: a missing SKR account reads as a zero
// balance (not an error), a real account parses, the price inverts a live USDC to SKR quote.
// The holder discount is gated on holding SKR and bounded by a hard ceiling.
jest.mock("@solana/web3.js", () => {
  class PublicKey {
    value: string;
    constructor(value: string) {
      // The real web3.js PublicKey throws on a non-base58 or wrong-length string. The mock
      // mirrors that for a sentinel bad value so the malformed-owner path can be exercised.
      if (typeof value !== "string" || value.length === 0 || value.includes("!")) {
        throw new Error("Invalid public key input");
      }
      this.value = value;
    }
    toBase58() {
      return this.value;
    }
    equals(other: PublicKey) {
      return this.value === other.value;
    }
  }
  class Connection {
    endpoint: string;
    constructor(endpoint: string) {
      this.endpoint = endpoint;
    }
  }
  class Transaction {}
  return { PublicKey, Connection, Transaction, VersionedTransaction: { deserialize: jest.fn() } };
});

jest.mock("@solana/spl-token", () => ({
  getAssociatedTokenAddressSync: jest.fn((mint, owner) => ({ ata: true, mint, owner })),
  createAssociatedTokenAccountIdempotentInstruction: jest.fn(),
  createTransferCheckedInstruction: jest.fn(),
  getAccount: jest.fn(),
}));

import { Buffer } from "buffer";
import { getAccount } from "@solana/spl-token";
import { setFetchImpl } from "../../bridge/net";
jest.mock("../../identity/storage", () => ({ readStoredIdentityKeys: jest.fn(async () => ({})) }));
jest.mock("../../bridge/session", () => ({ sessionToken: jest.fn(async () => "local-session"), invalidateSession: jest.fn() }));
import {
  applySkrHolderDiscount,
  MAX_SKR_HOLDER_DISCOUNT_BPS,
  readSkrTouchpoint,
  skrHolderDiscountBps,
  SKR_HOLDER_DISCLOSURE,
} from "../skr";

// A live USDC to SKR quote: 1 USDC in, 20 SKR out, so one SKR is worth 0.05 USDC.
const skrQuote = {
  inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  outputMint: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
  inAmount: "1000000",
  outAmount: "20000000",
  otherAmountThreshold: "19900000",
  swapMode: "ExactIn",
  slippageBps: 50,
  priceImpactPct: "0",
  routePlan: [],
};

// The Jupiter price fetch runs through the app streaming fetch (getStreamingFetch), the same
// path the device uses, so the price feed is injected with setFetchImpl rather than the global
// fetch. skr.ts reads the SKR price through swap.ts getQuote, which streams the response body, so
// the mock models a readable device response with a getReader stream, the same shape swap.test.ts
// uses.
function streamResponse(
  bodyText: string,
  init: { ok?: boolean; status?: number; contentLength?: string | null } = {},
): Response {
  const bytes = Uint8Array.from(Buffer.from(bodyText, "utf8"));
  let sent = false;
  const reader = {
    read: async (): Promise<{ done: boolean; value?: Uint8Array }> => {
      if (sent) return { done: true, value: undefined };
      sent = true;
      return { done: false, value: bytes };
    },
    cancel: async () => {},
  };
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    headers: { get: () => init.contentLength ?? null },
    body: { getReader: () => reader },
  } as unknown as Response;
}

function streamJson(value: unknown, init: { ok?: boolean; status?: number } = {}): Response {
  return streamResponse(JSON.stringify(value), init);
}

function mockQuoteFetch(): void {
  setFetchImpl(jest.fn(async () => streamJson(skrQuote)));
}

beforeEach(() => {
  (getAccount as jest.Mock).mockReset();
  mockQuoteFetch();
});

afterEach(() => {
  jest.restoreAllMocks();
  setFetchImpl(null);
  (global as { fetch?: unknown }).fetch = undefined;
});

describe("readSkrTouchpoint balance", () => {
  it("returns 0 for a wallet with no SKR account", async () => {
    (getAccount as jest.Mock).mockRejectedValueOnce(new Error("account does not exist"));
    const t = await readSkrTouchpoint("OWNERaddress1111");
    expect(t.skrBalanceUi).toBe("0");
    expect(t.isHolder).toBe(false);
  });

  it("parses a real SKR balance and flags the holder, with a live price", async () => {
    (getAccount as jest.Mock).mockResolvedValueOnce({ amount: 1234567n });
    const t = await readSkrTouchpoint("OWNERaddress1111");
    expect(t.skrBalanceUi).toBe("1.234567");
    expect(t.isHolder).toBe(true);
    expect(t.skrPriceInUsdc).toBeCloseTo(0.05, 6);
  });

  it("reads no balance and never holds when no wallet is connected", async () => {
    const t = await readSkrTouchpoint(null);
    expect(t.skrBalanceUi).toBe("0");
    expect(t.isHolder).toBe(false);
    expect(getAccount).not.toHaveBeenCalled();
  });

  it("returns a 0 price when the quote feed is unavailable, keeping the balance", async () => {
    (getAccount as jest.Mock).mockResolvedValueOnce({ amount: 5000000n });
    setFetchImpl(jest.fn(async () => streamResponse("unavailable", { ok: false, status: 503 })));
    const t = await readSkrTouchpoint("OWNERaddress1111");
    expect(t.skrBalanceUi).toBe("5");
    expect(t.isHolder).toBe(true);
    expect(t.skrPriceInUsdc).toBe(0);
  });
});

describe("readSkrTouchpoint safety", () => {
  it("labels the holder badge as a client read, not an attestation", async () => {
    (getAccount as jest.Mock).mockResolvedValueOnce({ amount: 1n });
    const t = await readSkrTouchpoint("OWNERaddress1111");
    expect(t.holderDisclosure).toMatch(/not an attestation/i);
    expect(SKR_HOLDER_DISCLOSURE).toMatch(/not an attestation/i);
  });

  it("degrades to a safe non-holder when the owner address is malformed", async () => {
    const t = await readSkrTouchpoint("bad!address");
    expect(t.skrBalanceUi).toBe("0");
    expect(t.isHolder).toBe(false);
    expect(getAccount).not.toHaveBeenCalled();
  });

  it("keeps isHolder and a bounded discount even when the price feed is hostile", async () => {
    (getAccount as jest.Mock).mockResolvedValueOnce({ amount: 10n }); // dust holder
    setFetchImpl(
      jest.fn(async () =>
        streamJson({
          inputMint: "U",
          outputMint: "S",
          inAmount: "0",
          outAmount: "NaN",
          otherAmountThreshold: "abc",
          slippageBps: 50,
          priceImpactPct: "x",
          routePlan: [],
        }),
      ),
    );
    const t = await readSkrTouchpoint("OWNERaddress1111");
    expect(t.isHolder).toBe(true);
    expect(Number.isFinite(t.skrPriceInUsdc)).toBe(true);
    expect(t.skrPriceInUsdc).toBeGreaterThanOrEqual(0);
    const d = applySkrHolderDiscount("2.00", t.isHolder, 999999);
    expect(d.bps).toBeLessThanOrEqual(MAX_SKR_HOLDER_DISCOUNT_BPS);
    expect(Number.isNaN(Number(d.discountedUi))).toBe(false);
  });
});

describe("skr holder discount", () => {
  it("gives a non-holder no discount", () => {
    const d = applySkrHolderDiscount("2.00", false, 1500);
    expect(d.bps).toBe(0);
    expect(d.savingUi).toBe("0");
    expect(d.discountedUi).toBe("2");
  });

  it("gives a holder the creator-set discount within the ceiling", () => {
    const d = applySkrHolderDiscount("2.00", true, 1500);
    expect(d.bps).toBe(1500);
    expect(d.savingUi).toBe("0.3");
    expect(d.discountedUi).toBe("1.7");
  });

  it("clamps a holder discount to the bounded ceiling", () => {
    const d = applySkrHolderDiscount("2.00", true, 999999);
    expect(d.bps).toBe(MAX_SKR_HOLDER_DISCOUNT_BPS);
    expect(d.bps).toBe(2500);
    expect(d.discountedUi).toBe("1.5");
  });

  it("gates the bps on holding SKR and clamps the creator request", () => {
    expect(skrHolderDiscountBps(false, 2000)).toBe(0);
    expect(skrHolderDiscountBps(true, 2000)).toBe(2000);
    expect(skrHolderDiscountBps(true, 100000)).toBe(2500);
    expect(skrHolderDiscountBps(true)).toBe(1000);
  });

  it("stays bounded on a hostile creator bps (NaN, negative or non-finite)", () => {
    expect(skrHolderDiscountBps(true, Number.NaN)).toBe(1000);
    expect(skrHolderDiscountBps(true, Number.POSITIVE_INFINITY)).toBe(1000);
    expect(skrHolderDiscountBps(true, -5000)).toBe(0);
    const d = applySkrHolderDiscount("2.00", true, Number.NaN);
    expect(d.bps).toBeLessThanOrEqual(MAX_SKR_HOLDER_DISCOUNT_BPS);
    expect(Number(d.discountedUi)).toBeGreaterThanOrEqual(0);
  });
});
