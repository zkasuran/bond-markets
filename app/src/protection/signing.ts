import { requireAuth } from "./gate";

/** User-authored room and wallet signatures share the device's signing policy. */
export async function approveSigning(reason: string): Promise<void> {
  const result = await requireAuth("unlockKey", { reason });
  if (!result.ok) throw new Error(result.outcome === "no_pin"
    ? "Set a PIN in Protection to sign on this device."
    : "Signing was not approved.");
}
