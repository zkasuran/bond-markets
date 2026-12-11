import proof from "../../../../server/test/contracts/seeker-verify.json";
import issuer from "../../../../server/test/contracts/seeker-key.json";
import { generateKeypair, publicKeyToSolanaAddress } from "../../identity/keys";
import { verifySeekerAttestation } from "../attestation";

const other = generateKeypair();
const otherAddress = publicKeyToSolanaAddress(other.publicKey);

it("checks the signed J11 response with the matching key route response", () => {
  expect(verifySeekerAttestation(proof, issuer.publicKey, proof.did, proof.wallet)).toBe(true);
});

it.each([
  { did: other.did }, { wallet: otherAddress }, { sgtMint: otherAddress },
  { issuedAt: new Date(0).toISOString() }, { sig: "_".repeat(86) }, { publicKey: issuer.publicKey },
])("rejects a changed proof field %o", (change) => {
  const changed = { ...proof, ...change };
  expect(verifySeekerAttestation(changed, issuer.publicKey, changed.did, changed.wallet)).toBe(false);
});

it("rejects a different issuer, member or connected wallet even with the original signature", () => {
  expect(verifySeekerAttestation(proof, otherAddress, proof.did)).toBe(false);
  expect(verifySeekerAttestation(proof, issuer.publicKey, other.did)).toBe(false);
  expect(verifySeekerAttestation(proof, issuer.publicKey, proof.did, otherAddress)).toBe(false);
});
