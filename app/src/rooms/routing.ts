// Mention routing and thread-to-transcript mapping. A mention carries a member's stable
// did, not a display string, so routing to an agent is unambiguous. Mentioning an agent
// is the trigger to run it against the current thread. See DESIGN.md sec 6.
import type { BondNode, NodeRef } from "../model/node";
import type { ChatMessage } from "../bridge/adapter";
import { isType } from "../model/messages";
import type { Membership } from "./roles";

/** The agent members addressed by the message, including a token card's caption. */
export function agentMentions(node: BondNode, members: Membership[]): Membership[] {
  if (!isType(node, "text") && !isType(node, "token_card")) return [];
  const ids = new Set(node.payload.mentions ?? []);
  return members.filter((m) => m.kind === "agent" && ids.has(m.did));
}

/** Turn a linear branch of nodes into an OpenAI-style transcript for an adapter. Text is
 *  mapped by author kind; a mention prefix is stripped so the agent sees a clean prompt. */
export function threadToChatMessages(
  nodes: BondNode[],
  systemPrompt?: string,
  /** The agent this transcript is for. Its own messages are "assistant"; another agent's are
   *  passed as "user" turns labelled with that agent's name, so in a room with several agents
   *  each one knows which replies were its own. Omitted, every agent message is "assistant". */
  selfDid?: string,
): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  if (systemPrompt) msgs.push({ role: "system", content: systemPrompt });
  for (const n of nodes) {
    if (!isType(n, "text") && !isType(n, "token_card")) continue;
    const body = n.payload.body?.trim();
    if (!body) continue;
    if (n.author.kind !== "agent") {
      msgs.push({ role: "user", content: body });
    } else if (selfDid === undefined || n.author.did === selfDid) {
      msgs.push({ role: "assistant", content: body });
    } else {
      msgs.push({ role: "user", content: `[${n.author.displayName}, another agent]: ${body}` });
    }
  }
  return msgs;
}

export function handoffRef(targetNodeId: string): NodeRef {
  return { kind: "handoff", target: targetNodeId };
}

/** A stable idempotency key for a handoff, so a retried handoff does not spawn twice. */
export function handoffIdempotencyKey(fromNodeId: string, toAgentDid: string): string {
  return `${fromNodeId}:${toAgentDid}`;
}
