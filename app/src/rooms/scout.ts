import type { Identity } from "../model/node";
import { agentDidForHandle, type AgentProfile } from "./agents";

export const SCOUT_PROFILE: AgentProfile = {
  did: "did:bond:scout",
  handle: "scout",
  displayName: "Scout",
  bridgeId: "bond",
  createdAt: new Date(0).toISOString(),
};

/** Older installations could already own an agent called @scout on another bridge. */
export function withScoutProfile(agents: Record<string, AgentProfile>): Record<string, AgentProfile> {
  if (Object.values(agents).some((agent) => agent.handle === SCOUT_PROFILE.handle)) return agents;
  return { ...agents, [SCOUT_PROFILE.did]: SCOUT_PROFILE };
}

export function isScoutAuthor(author: Identity): boolean {
  return author.kind === "agent" && (author.did === SCOUT_PROFILE.did || author.did === agentDidForHandle(SCOUT_PROFILE.handle));
}
