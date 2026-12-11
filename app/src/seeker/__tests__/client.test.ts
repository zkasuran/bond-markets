import { base64 } from "@scure/base";
import challenge from "../../../../server/test/contracts/seeker-siws.json";
import { setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { generateKeypair, publicKeyToSolanaAddress } from "../../identity/keys";
import { createSeekerClient } from "../client";

const signer = generateKeypair();
const wallet = generateKeypair();
const address = publicKeyToSolanaAddress(wallet.publicKey);
const result = { address: base64.encode(wallet.publicKey), signed_message: "c2l3cw==", signature: "YQ==" };
const serve = jest.fn();
const client = createSeekerClient(signer, "https://bond.test/v1");
beforeEach(() => {
  invalidateSession();
  serve.mockReset();
  setFetchImpl(async (url, init) => {
    if (url.endsWith("/session/challenge")) return Response.json({ challenge: "device-login" });
    if (url.endsWith("/session")) return Response.json({ token: "session", expiresAt: Date.now() + 3600_000 });
    return serve(url, init);
  });
});
afterEach(() => setFetchImpl(null));

it("does not post verification after a cancelled prompt or a wallet account switch", async () => {
  serve.mockImplementation(async () => Response.json(challenge));
  await expect(client.verify(address, async () => { throw new Error("Declined"); })).rejects.toThrow("Declined");
  await expect(client.verify(address, async () => ({ ...result, address: base64.encode(signer.publicKey) }))).rejects.toThrow("wallet changed");
  expect(serve.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("https://bond.test/v1/seeker/siws"));
});

it.each([{ uri: "https://another.test" }, { statement: "Sign a different request" }, { nonce: "" }])(
  "does not launch the wallet with a malformed challenge %o", async (change) => {
    serve.mockResolvedValue(Response.json({ ...challenge, ...change }));
    const signIn = jest.fn();
    await expect(client.verify(address, signIn)).rejects.toThrow();
    expect(signIn).not.toHaveBeenCalled();
  });

it("explains a missing Genesis Token without retrying the single-use nonce", async () => {
  serve.mockResolvedValueOnce(Response.json(challenge)).mockResolvedValueOnce(Response.json({ code: "no_sgt" }, { status: 403 }));
  await expect(client.verify(address, async () => result)).rejects.toThrow(/no Seeker Genesis Token/);
  expect(serve).toHaveBeenCalledTimes(2);
});
