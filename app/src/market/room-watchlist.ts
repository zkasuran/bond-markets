import { verifyNode } from "../identity/sign";
import { isType, type TypedNode } from "../model/messages";
import type { BondNode } from "../model/node";
import { compareNodes } from "../model/thread";
import type { WatchedToken } from "../model/watch";

function watchChanges(roomId: string, nodes: readonly BondNode[]): TypedNode<"watch">[] {
  return nodes.filter((node): node is TypedNode<"watch"> =>
    node.roomId === roomId && node.author?.kind === "human"
    && Number.isSafeInteger(node.lamport) && node.lamport > 0
    && isType(node, "watch") && verifyNode(node) === "verified",
  ).sort(compareNodes);
}

/** The input order does not matter. The last operation in Bond's causal order wins.
 *  An add updates in place until a remove; a later re-add goes to the end. */
export function roomWatchlist(roomId: string, nodes: readonly BondNode[]): WatchedToken[] {
  const tokens = new Map<string, WatchedToken>();
  for (const { payload } of watchChanges(roomId, nodes)) {
    if (payload.action === "remove") tokens.delete(payload.address);
    else tokens.set(payload.address, { address: payload.address, symbol: payload.symbol });
  }
  return [...tokens.values()];
}

/** Include removals so reconnecting with an older copy cannot restore a removed token. */
export function digestWatchEdits(roomId: string, nodes: readonly BondNode[]): TypedNode<"watch">[] {
  const seen = new Set<string>();
  const latest: TypedNode<"watch">[] = [];
  for (const node of watchChanges(roomId, nodes).reverse()) {
    if (seen.has(node.payload.address)) continue;
    seen.add(node.payload.address);
    latest.push(node);
    if (latest.length === 64) break;
  }
  return latest;
}
