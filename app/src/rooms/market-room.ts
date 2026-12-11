import type { Membership } from "./roles";
import { SCOUT_PROFILE } from "./scout";

export const MARKET_ROOM_TITLES = { starter: "Market chat", demo: "Market chat demo" } as const;
export type MarketRoomPreset = keyof typeof MARKET_ROOM_TITLES;

export function scoutMembership(joinedAt: string): Membership {
  const { did, displayName, handle, bridgeId } = SCOUT_PROFILE;
  return {
    did,
    displayName,
    handle,
    kind: "agent",
    role: "agent",
    bridgeId,
    joinedAt,
  };
}

export const PNL_PROMPT = "Show my PnL";
const MARKET_SETUP_PROMPTS = ["What's the price of SOL?", "Check JUP for safety", "What's trending on Solana?"];
const SCOUT_PROMPTS = ["What is trending on Solana right now?", "Is $BONK safe to hold?", PNL_PROMPT];
const BOND_PROMPTS = ["What is my USDC balance on devnet?", "Quote 1 SOL to USDC on Jupiter", "What skills can you run?"];

export function roomStarters(agents: Membership[], marketSetup = true) {
  const scout = agents.find(({ did, handle, bridgeId }) => handle === SCOUT_PROFILE.handle
    && bridgeId === SCOUT_PROFILE.bridgeId && (!marketSetup || did === SCOUT_PROFILE.did));
  const scoutPrompts = marketSetup ? MARKET_SETUP_PROMPTS : SCOUT_PROMPTS;
  return { agent: scout ?? agents[0], market: !!scout, prompts: scout ? scoutPrompts : BOND_PROMPTS };
}
