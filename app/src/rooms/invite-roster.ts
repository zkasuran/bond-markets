import { didToPublicKey } from "../identity/keys";
import type { Membership } from "./roles";

const MAX_PEOPLE = 256;

/** The relay announces admitted device IDs. Roles and agent settings already on the phone stay local. */
export function mergeInviteRoster(current: Membership[], self: string, frame: Record<string, unknown>): Membership[] {
  const owner = current.find((m) => m.role === "owner")?.did;
  const { people } = frame;
  if (!owner || owner !== frame.ownerDid || !Array.isArray(people) || people.length >= MAX_PEOPLE) return current;
  const known = new Set(current.map((m) => m.did));
  const additions: Membership[] = [];
  let includesSelf = self === owner;
  for (const person of people) {
    if (!person || typeof person !== "object") return current;
    const { did, joinedAt } = person;
    if (typeof did !== "string" || did.length > 128 || typeof joinedAt !== "string" || joinedAt.length !== 24 ||
      !Number.isFinite(Date.parse(joinedAt))) return current;
    if (did === self) includesSelf = true;
    if (known.has(did)) continue;
    try { didToPublicKey(did); } catch { return current; }
    known.add(did);
    additions.push({ did, displayName: `Member ${did.slice(-6)}`, joinedAt, kind: "human", role: "member" });
  }
  if (!includesSelf || !additions.length || current.filter((m) => m.kind === "human").length + additions.length > MAX_PEOPLE) return current;
  return [...current, ...additions];
}
