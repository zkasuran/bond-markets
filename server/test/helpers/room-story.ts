// A disposable Bond server for the phone's room story. Only fixture controls use
// IPC. Every phone request goes over HTTP through the normal authenticated routes.
import { randomUUID } from "node:crypto";
import { Transaction } from "@solana/web3.js";
import { base58Encode } from "../../src/agent/skills.js";
import { fakeCallRpc } from "./fake-call-rpc.js";
import { COINGECKO_MINTS, createFakeCoingecko, readCoingeckoFixture } from "./fake-coingecko.js";

const wallet = process.argv[2];
if (!process.send || !wallet) throw new Error("Start the room fixture with a test wallet and an IPC channel.");
const blockTime = Date.parse("2026-12-11T12:07:17Z") / 1000;
let clock = Date.parse("2026-12-11T12:06:50Z");
Date.now = () => clock;

const { jup } = COINGECKO_MINTS;
const prices = readCoingeckoFixture("simple_token_price") as { data: { attributes: { token_prices: Record<string, string> } } };
const high = prices.data.attributes.token_prices[jup];
const posted = readCoingeckoFixture("token_jup") as { data: { attributes: { price_usd: string } } };
prices.data.attributes.token_prices[jup] = posted.data.attributes.price_usd;

// Replay the recorded amounts for the generated wallet. The two upstream owner
// fields must agree before the real server reader will accept them.
const pnl = readCoingeckoFixture("wallet_pnl_sample1") as { data: { id: string; attributes: { wallet_address: string } } };
pnl.data.id = pnl.data.attributes.wallet_address = wallet;
const upstream = createFakeCoingecko({ respond: ({ path }) => {
  if (path === `/onchain/simple/networks/solana/token_price/${jup}`) return Response.json(prices);
  if (path === `/onchain/wallets/${wallet}/pnl`) return Response.json(pnl);
} });
const rpc = fakeCallRpc();
process.env.COINGECKO_BASE_URL = "https://market.invalid/api/v3";
process.env.COINGECKO_API_KEY = randomUUID();
process.env.SOLANA_DEVNET_RPC = "https://devnet.invalid";
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === "https://market.invalid") return upstream.fetch(input, init);
  if (url.origin === "https://devnet.invalid") return rpc.send(input, init);
  throw new Error(`Unexpected upstream: ${url.origin}`);
};

// Construct the shared market service after installing the clock and fake I/O.
const { buildApp } = await import("../../src/index.js");
const { AlertEngine } = await import("../../src/alerts/engine.js");
const alerts = new AlertEngine({ intervalMs: 2_147_483_647 });
const app = await buildApp({ alerts });
process.once("disconnect", () => { void app.close(); });
process.on("message", async (step: { wire: string } | { sample: "low" | "high" }) => {
  if ("wire" in step) {
    const tx = Transaction.from(Buffer.from(step.wire, "base64"));
    if (!tx.signature || !tx.verifySignatures()) throw new Error("The wallet must sign the submitted wire bytes.");
    const signature = base58Encode(tx.signature);
    rpc.records.set(signature, { wire: step.wire, blockTime });
    clock = Math.max(clock, Date.parse("2026-12-11T12:30:00Z")); // The block's minute candle has closed.
    process.send!(signature);
  } else {
    if (step.sample === "high") {
      prices.data.attributes.token_prices[jup] = high;
      clock += 60_000; // Beyond the price cache TTL. No wall-clock polling.
    }
    await alerts.evaluate();
    process.send!(new Date(clock).toISOString());
  }
});
process.send(`${await app.listen({ host: "127.0.0.1", port: 0 })}/v1`);
