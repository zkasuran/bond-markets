import receipt from "../../../../server/test/contracts/calls-verify.json";
import { setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { generateKeypair } from "../../identity/keys";
import type { CallNodePayload } from "../../model/call";
import { isOffline } from "../../utils/network-state";
import { verifyCall } from "../client";

jest.mock("../../utils/network-state", () => ({ isOffline: jest.fn(() => false) }));

const gateway = "https://bond.example/v1";
const { call, cluster, signature } = receipt;
const payload = { call, cluster, signature, note: "Room only", symbol: "JUP" } as CallNodePayload;

function fakeGateway(reply: (attempt: number) => Response) {
  let attempts = 0;
  let sessions = 0;
  setFetchImpl(async (url, init) => {
    if (url === `${gateway}/session/challenge`) return Response.json({ challenge: "calls-test" });
    if (url === `${gateway}/session`) return Response.json({ token: `session-${++sessions}`, expiresAt: Date.now() + 3_600_000 });
    expect(url).toBe(`${gateway}/calls/verify`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ authorization: `Bearer session-${sessions}`, "content-type": "application/json" });
    expect(JSON.parse(init?.body ?? "{}")).toEqual({ call, cluster, signature });
    return reply(++attempts);
  });
  const signer = generateKeypair();
  return () => verifyCall(payload, signer, undefined, gateway);
}

afterEach(() => {
  invalidateSession();
  setFetchImpl(null);
  jest.mocked(isOffline).mockReturnValue(false);
});

it("posts only the call anchor, renews a rejected session and uses the block-time price", async () => {
  const reply = jest.fn((attempt: number) => attempt === 1 ? Response.json({}, { status: 401 }) : Response.json(receipt));
  await expect(fakeGateway(reply)()).resolves.toEqual({ status: "verified", blockTime: receipt.blockTime, entry: receipt.entry });
  expect(reply).toHaveBeenCalledTimes(2);
});

it.each([
  { ...receipt, call: { ...call, direction: "down" } },
  { ...receipt, cluster: "mainnet-beta" },
  { ...receipt, signature: "different" },
  { ...receipt, hash: "different" },
  { ...receipt, entry: { ...receipt.entry, at: "2026-12-11T06:23:00.000Z" } },
])("keeps verification pending when a success response does not match the anchor", async (mismatch) => {
  await expect(fakeGateway(() => Response.json(mismatch))()).rejects.toMatchObject({ retryAfterMs: 0 });
});

it.each([["not_finalized", 5_000], ["price_pending", 15_000]])("keeps %s pending for a retry", async (error, retryAfterMs) => {
  await expect(fakeGateway(() => Response.json({ error }, { status: 409 }))()).rejects.toMatchObject({ retryAfterMs });
});

it("rejects a terminal memo mismatch and keeps service failures pending", async () => {
  const verify = fakeGateway((attempt) => attempt === 1
    ? Response.json({ error: "wrong_memo" }, { status: 422 })
    : Response.json({ error: "rpc_unavailable" }, { status: 503 }));
  await expect(verify()).resolves.toEqual({ status: "rejected", message: "The memo does not match this call." });
  await expect(verify()).rejects.toMatchObject({ message: expect.stringContaining("Solana could not check the call"), retryAfterMs: 2_000 });
});

it("keeps a submitted call pending when the phone is offline or entry prices are rate limited", async () => {
  const reply = jest.fn(() => Response.json({ error: "rate_limited" }, { status: 429 }));
  const verify = fakeGateway(reply);
  jest.mocked(isOffline).mockReturnValue(true);
  await expect(verify()).rejects.toMatchObject({ message: expect.stringContaining("airplane mode"), retryAfterMs: 0 });
  expect(reply).not.toHaveBeenCalled();
  jest.mocked(isOffline).mockReturnValue(false);
  await expect(verify()).rejects.toMatchObject({ message: expect.stringContaining("rate limited"), retryAfterMs: 0 });
  expect(reply).toHaveBeenCalledTimes(1);
});
