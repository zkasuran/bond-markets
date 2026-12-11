import { base64urlnopad } from "@scure/base";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TestRenderer, { act } from "react-test-renderer";
import receipt from "../../../../server/test/contracts/calls-verify.json";
import leaderboard from "../../../../server/test/contracts/calls-leaderboard.json";
import { bondGatewayBaseUrl, setFetchImpl } from "../../bridge/net";
import { invalidateSession } from "../../bridge/session";
import { CallReceipt } from "../../calls/CallReceipt";
import { callHash } from "../../calls/payload";
import { callVerificationOptions } from "../../calls/verification";
import { Button } from "../../components/ui/Button";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "../../identity/keys";
import type { CallAnchor } from "../../model/call";
import { useBond } from "../../state/store";
import { cacheSeekerKey } from "../profile";
import { SeekerBadge } from "../SeekerBadge";
import { seekerIssuerQuery } from "../use-seeker-key";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-secure-store", () => {
  const values = new Map<string, string>();
  return { getItemAsync: async (k: string) => values.get(k), setItemAsync: async (k: string, v: string) => values.set(k, v) };
});

it.each([true, false])("attaches the profile on normal call verification and badges only the matching rank (match: %s)", async (match) => {
  const device = generateKeypair();
  const issuer = generateKeypair();
  const key = publicKeyToSolanaAddress(issuer.publicKey);
  const fields = { did: device.did, issuedAt: receipt.call.entryAt, sgtMint: publicKeyToSolanaAddress(generateKeypair().publicKey), wallet: receipt.call.caller };
  const proof = { ...fields, sig: base64urlnopad.encode(signBytes(new TextEncoder().encode(JSON.stringify(fields)), issuer.secretKey)) };
  const author = { did: device.did, displayName: "Ada", kind: "human" as const, seekerAttestation: proof };
  const viewer = match ? device : generateKeypair();
  useBond.setState({ identity: match ? author : { did: viewer.did, displayName: "Reader", kind: "human" }, secretKey: viewer.secretKey });
  const anchor = { call: { ...receipt.call, did: author.did }, cluster: receipt.cluster, signature: receipt.signature } as CallAnchor;
  const gateway = bondGatewayBaseUrl();
  await cacheSeekerKey(gateway, key);
  const cache = new QueryClient();
  cache.setQueryData(seekerIssuerQuery(gateway), key);
  const verified = jest.fn();
  const ranked = jest.fn();
  setFetchImpl(async (url, init) => {
    if (url.endsWith("/session/challenge")) return Response.json({ challenge: "device-challenge" });
    if (url.endsWith("/session")) return Response.json({ token: "device-session", expiresAt: Date.now() + 3_600_000 });
    expect(init?.headers?.authorization).toBe("Bearer device-session");
    if (url.endsWith("/calls/verify")) {
      verified(JSON.parse(init!.body!));
      return Response.json({ ...receipt, ...anchor, hash: callHash(anchor.call), sgtMint: proof.sgtMint });
    }
    expect(url).toBe(`${gateway}/calls/leaderboard?room=${encodeURIComponent(anchor.call.room)}`);
    ranked();
    return Response.json({ ...leaderboard, leaderboard: [{ ...leaderboard.leaderboard[0], did: author.did,
      caller: proof.sgtMint, sgtMint: proof.sgtMint, wallet: match ? proof.wallet : key, calls: 2 }] });
  });
  let tree: TestRenderer.ReactTestRenderer | undefined;
  try {
    // CallSheet prefetch and the receipt share this query. Attestation is a sibling of the immutable call.
    await cache.fetchQuery(callVerificationOptions(anchor, viewer, proof));
    await act(async () => { tree = TestRenderer.create(<QueryClientProvider client={cache}><CallReceipt payload={anchor} author={author} /></QueryClientProvider>); });
    expect(verified.mock.calls).toEqual([[{ ...anchor, attestation: proof }]]);
    expect(ranked).not.toHaveBeenCalled();
    const button = tree!.root.findAllByType(Button).find((b) => b.props.title === "View room rank");
    expect(button).toBeDefined();
    await act(async () => { button!.props.onPress(); });
    const text = match ? "#1 Ada" : "No Seeker rank for this caller yet.";
    const deadline = Date.now() + 15_000;
    while (!JSON.stringify(tree!.toJSON()).includes(text) && Date.now() < deadline) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
    expect(JSON.stringify(tree!.toJSON())).toContain(text);
    expect(tree!.root.findAllByType(SeekerBadge)).toHaveLength(match ? 1 : 0);
    expect(ranked).toHaveBeenCalledTimes(1);
  } finally {
    act(() => tree?.unmount());
    cache.clear();
    setFetchImpl(null);
    invalidateSession();
    useBond.setState(useBond.getInitialState(), true);
  }
});
