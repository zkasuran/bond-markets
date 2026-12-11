import { useMemo } from "react";
import { Pill } from "../components/ui/Badge";
import type { Identity } from "../model/node";
import { verifySeekerAttestation } from "./attestation";
import { useSeekerKey } from "./use-seeker-key";

export function SeekerBadge() {
  return <Pill label="Seeker" tone="brand" />;
}

export function ProfileSeekerBadge({ identity, wallet }: { identity: Identity; wallet?: string }) {
  const key = useSeekerKey(!!identity.seekerAttestation);
  const verified = useMemo(() => key && identity.kind === "human" &&
    verifySeekerAttestation(identity.seekerAttestation, key, identity.did, wallet), [identity, key, wallet]);
  return verified ? <SeekerBadge /> : null;
}
