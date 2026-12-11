export function isOffline(): boolean {
  return globalThis.navigator?.onLine === false;
}

export function onNetworkChange(listener: () => void): () => void {
  globalThis.addEventListener?.("online", listener);
  globalThis.addEventListener?.("offline", listener);
  return () => {
    globalThis.removeEventListener?.("online", listener);
    globalThis.removeEventListener?.("offline", listener);
  };
}
