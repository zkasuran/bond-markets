import { isSolanaAddress } from "../market/reference";
import type { BondState } from "../state/store";
import type { Membership } from "./roles";

const SCOUT_HANDLE = "scout";
const BOND_BRIDGE = "bond";

export function findRoomScout(members: readonly Membership[] = []) {
  return members.find((member) => member.kind === "agent" && member.handle === SCOUT_HANDLE
    && (member.bridgeId ?? BOND_BRIDGE) === BOND_BRIDGE);
}

export function scoutSafetyDraft(address: unknown, members: readonly Membership[]) {
  if (!isSolanaAddress(address)) return;
  const scout = findRoomScout(members);
  if (!scout) return;
  return {
    text: `What warning signs should I look for with Solana token ${address}?`,
    mention: scout.did,
    textOnlyMint: address,
  };
}

/** Add Scout only when the user picks a room that offers to add it. */
export async function addRoomScout(roomId: string, bond: BondState) {
  const profile = Object.values(bond.agents).find((agent) => agent.handle === SCOUT_HANDLE);
  if (profile) {
    if (profile.bridgeId !== BOND_BRIDGE) throw new Error("The @scout handle is already used by another bridge.");
    await bond.importAgent(roomId, SCOUT_HANDLE);
    return;
  }

  const bridge = bond.bridges.find(({ id }) => id === BOND_BRIDGE);
  if (!bridge) throw new Error("Connect the Bond gateway in Room settings and try again.");
  await bond.createAgent(roomId, bridge, { handle: SCOUT_HANDLE, displayName: "Scout" });
}
