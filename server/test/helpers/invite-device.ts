import { generateKeyPairSync, sign } from "node:crypto";
import { base58Encode } from "../../src/agent/skills.js";
import { issueSession, issueSessionChallenge, sessionMessageBytes } from "../../src/session.js";

export function inviteDevice() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const did = `did:key:z${base58Encode(Buffer.concat([Buffer.from([0xed, 0x01]), key]))}`;
  const challenge = issueSessionChallenge();
  const signature = sign(null, sessionMessageBytes(did, challenge), privateKey).toString("base64url");
  const session = issueSession({ did, challenge, signature })!;
  return { did, headers: { authorization: `Bearer ${session.token}` }, signBytes: (bytes: Uint8Array) => sign(null, bytes, privateKey).toString("base64url") };
}
