import { base64urlnopad } from "@scure/base";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { View } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { bondGatewayBaseUrl } from "../../bridge/net";
import { ThreadList } from "../../components/thread/ThreadList";
import { generateKeypair, publicKeyToSolanaAddress, signBytes } from "../../identity/keys";
import { createSignedNode } from "../../state/engine";
import type { Identity } from "../../model/node";
import { SeekerBadge } from "../SeekerBadge";
import { seekerIssuerQuery } from "../use-seeker-key";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({}) }));
jest.mock("../../market/hooks", () => ({ useVisibleMarketPrices: () => new Map() }));

it.each([true, false])("renders a badge only on signed messages belonging to the attested DID (trusted issuer: %s)", (trusted) => {
  const issuer = generateKeypair();
  const member = generateKeypair();
  const other = generateKeypair();
  const wallet = publicKeyToSolanaAddress(generateKeypair().publicKey);
  const sgtMint = publicKeyToSolanaAddress(generateKeypair().publicKey);
  const fields = { did: member.did, issuedAt: new Date().toISOString(), sgtMint, wallet };
  const proof = { ...fields, sig: base64urlnopad.encode(signBytes(new TextEncoder().encode(JSON.stringify(fields)), issuer.secretKey)) };
  const author: Identity = { did: member.did, kind: "human", displayName: "Ada" };
  const message = (profile: Identity, body: string, signer = member) => createSignedNode({
    roomId: "room", lamport: 1, parentId: null, author: profile, type: "text", payload: { body },
  }, signer.secretKey);
  const old = message(author, "Before verification");
  const recent = message({ ...author, seekerAttestation: proof }, "After verification");
  const copied = message({ ...author, did: other.did, seekerAttestation: proof }, "Copied profile", other);
  const relabelled = { ...recent, id: recent.id + "x", payload: { body: "Edited text" } };
  const agent = message({ ...author, kind: "agent", seekerAttestation: proof }, "Agent");
  const nodes = [old, recent, copied, relabelled, agent];
  const rows = nodes.map((node) => ({ node, depth: 0, hiddenCount: 0 }));
  const cache = new QueryClient();
  const key = trusted ? issuer.publicKey : generateKeypair().publicKey;
  cache.setQueryData(seekerIssuerQuery(bondGatewayBaseUrl()), publicKeyToSolanaAddress(key));
  let tree: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<QueryClientProvider client={cache}>
    <ThreadList rows={rows} nodes={nodes} initialIds={new Set(nodes.map((node) => node.id))} streaming={{}} onReply={() => {}} onToggleCollapse={() => {}}>
      <View />
    </ThreadList>
  </QueryClientProvider>); });
  const rendered = tree!.root.findAll((component) => !!component.props.row?.node && typeof component.props.onReply === "function");
  expect(rendered).toHaveLength(5);
  const badged = rendered.filter((row) => row.findAllByType(SeekerBadge).length);
  expect(badged.map((row) => row.props.row.node.payload.body)).toEqual(trusted ? ["Before verification", "After verification"] : []);
  act(() => tree.unmount());
  cache.clear();
});
