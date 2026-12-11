import { View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { verifyNode } from "@/identity/sign";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import { isCallCluster, isCallSignature } from "@/model/call";
import { isType } from "@/model/messages";
import type { BondNode } from "@/model/node";
import { useBond } from "@/state/store";
import { CallExplorerLink } from "./CallReceipt";
import { callHash } from "./payload";

export function readScoutResolution(node: BondNode) {
  if (!isType(node, "text") || !("scoutEvent" in node.payload) || node.payload.scoutEvent !== "call_resolution" ||
    !("resolution" in node.payload) || !node.payload.resolution || typeof node.payload.resolution !== "object") return null;
  const { signature, cluster, hash, summary, symbol } = node.payload.resolution as Record<string, unknown>;
  if (!isCallSignature(signature) || !isCallCluster(cluster) || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash) ||
    typeof summary !== "string" || typeof symbol !== "string") return null;
  return { signature, cluster, hash, summary, symbol, body: node.payload.body };
}

export function ScoutCallResult({ room, result }: { room: string; result: NonNullable<ReturnType<typeof readScoutResolution>> }) {
  // A wallet memo alone does not authenticate a device's display name. Use the matching signed post when this phone has it.
  const original = useBond((s) => s.nodes[room]?.find((n) => isType(n, "call") && n.payload.signature === result.signature &&
    n.payload.cluster === result.cluster && n.payload.call.room === room && n.author.did === n.payload.call.did &&
    callHash(n.payload.call) === result.hash && verifyNode(n) === "verified"));
  const body = original && isType(original, "call")
    ? `@${original.author.displayName}'s ${original.payload.symbol ?? result.symbol} ${result.summary}` : result.body;
  return <View style={{ gap: 4 }}>
    <Txt variant="body" style={{ fontVariant: ["tabular-nums"] }}>{body}</Txt>
    <CallExplorerLink signature={result.signature} cluster={result.cluster} />
    <PoweredByCoingecko />
  </View>;
}
