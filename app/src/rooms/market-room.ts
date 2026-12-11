import type { Membership } from "./roles";

export const MARKET_ROOM_TITLES = { starter: "Market chat", demo: "Market chat demo" } as const;
export type MarketRoomPreset = keyof typeof MARKET_ROOM_TITLES;

// Keep the built-in DID distinct from a user-created agent with the same handle.
const SCOUT_DID = "did:bond:scout";

export function scoutMembership(joinedAt: string): Membership {
  return {
    did: SCOUT_DID,
    displayName: "Scout",
    handle: "scout",
    kind: "agent",
    role: "agent",
    bridgeId: "bond",
    joinedAt,
  };
}

const SCOUT_PROMPTS = ["What's the price of SOL?", "Check JUP for safety", "What's trending on Solana?"];
const BOND_PROMPTS = ["What is my USDC balance on devnet?", "Quote 1 SOL to USDC on Jupiter", "What skills can you run?"];

export function roomStarters(agents: Membership[]) {
  const scout = agents.find(({ did }) => did === SCOUT_DID);
  return { agent: scout ?? agents[0], market: !!scout, prompts: scout ? SCOUT_PROMPTS : BOND_PROMPTS };
}
