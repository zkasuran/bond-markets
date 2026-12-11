import { requireOptionalNativeModule } from "expo";

const connectivity = requireOptionalNativeModule<{
  isOffline: () => boolean | null;
  addListener: (event: "onConnectionChanged", listener: () => void) => { remove: () => void };
}>("BondConnectivity");

export function isOffline(): boolean {
  return connectivity?.isOffline?.() === true;
}

export function onNetworkChange(listener: () => void): () => void {
  const subscription = connectivity?.addListener?.("onConnectionChanged", listener);
  return () => subscription?.remove();
}
