import { fileURLToPath } from "node:url";
import { STATUS_CODES } from "node:http";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Principal } from "../session.js";
import { sendBodyError } from "../market/http-errors.js";
import { loadSeekerSigner } from "./attestation.js";
import { SeekerError } from "./errors.js";
import { mainnetSgtReader } from "./mainnet.js";
import { SeekerChallenges, verifiedWallet, verifyRequest } from "./siws.js";
import { SeekerClaims } from "./storage.js";

function deviceDid(request: FastifyRequest): string {
  const principal = request.getDecorator<Principal>("principal");
  if (principal.kind !== "device") {
    throw new SeekerError(403, "device_required", "Sign in with the member's device session.");
  }
  return principal.did;
}

function withStorage<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof SeekerError) throw error;
    throw new SeekerError(503, "storage_unavailable", "Seeker verification storage is unavailable.");
  }
}

export async function seekerRoutes(app: FastifyInstance): Promise<void> {
  const challenges = new SeekerChallenges(process.env.IDENTITY_DOMAIN || "localhost");
  const dataDir = process.env.DATA_DIR || fileURLToPath(new URL("../../data/", import.meta.url));
  const claims = new SeekerClaims(dataDir);
  const readMints = mainnetSgtReader(process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com");
  let key: ReturnType<typeof loadSeekerSigner> | undefined;
  const signer = () => key ??= loadSeekerSigner(dataDir, process.env.SERVER_SIGNING_SECRET);

  app.setErrorHandler((error, _request, reply) => {
    const bodyError = sendBodyError(reply, error);
    if (bodyError) return bodyError;
    const failure = error instanceof SeekerError ? error : new SeekerError(503, "verification_unavailable", "Seeker verification is unavailable. Try again shortly.");
    const { statusCode, code, message } = failure;
    return reply.code(statusCode).send({ statusCode, code, error: STATUS_CODES[statusCode], message });
  });

  app.get("/v1/seeker/key", async () => withStorage(() => ({ publicKey: signer().publicKey })));
  app.get("/v1/seeker/siws", async (request) => challenges.issue(deviceDid(request)));
  app.post("/v1/seeker/verify", { bodyLimit: 4096 }, async (request) => {
    const did = deviceDid(request);
    const parsed = verifyRequest.safeParse(request.body);
    if (!parsed.success) throw new SeekerError(400, "invalid_request", "Provide the nonce, device DID and wallet sign-in result.");
    if (parsed.data.did !== did) throw new SeekerError(403, "wrong_device", "Use the device that requested this sign-in.");

    const payload = challenges.consume(parsed.data.nonce, did);
    const wallet = verifiedWallet(payload, parsed.data.signInResult);
    const mints = await readMints(wallet, request.signal);
    if (!mints.length) throw new SeekerError(403, "no_sgt", "This wallet does not hold a Seeker Genesis Token.");

    return withStorage(() => {
      const signingKey = signer();
      const mint = claims.claim(wallet, mints);
      return signingKey.attest(did, wallet, mint, new Date().toISOString());
    });
  });
}
