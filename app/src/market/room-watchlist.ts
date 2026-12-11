import { verifyNode } from "../identity/sign";
import { isType, type TypedNode } from "../model/messages";
import type { BondNode } from "../model/node";
import { compareNodes } from "../model/thread";
import type { WatchedToken } from "../model/watch";

/** The input order does not matter. The last operation in Bond's causal order wins.
 *  An add updates in place until a remove; a later re-add goes to the end. */
export function roomWatchlist(roomId: string, nodes: readonly BondNode[]): WatchedToken[] {
  const changes = nodes.filter((node): node is TypedNode<"watch"> =>
    node.roomId === roomId && node.author?.kind === "human"
    && Number.isSafeInteger(node.lamport) && node.lamport > 0
    && isType(node, "watch") && verifyNode(node) === "verified",
  );
  const tokens = new Map<string, WatchedToken>();
  for (const { payload } of changes.sort(compareNodes)) {
    if (payload.action === "remove") tokens.delete(payload.address);
    else tokens.set(payload.address, { address: payload.address, symbol: payload.symbol });
  }
  return [...tokens.values()];
}
