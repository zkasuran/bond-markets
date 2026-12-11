export function tokenSafetyRoute(address: string, source?: { roomId?: string; parentId?: string }) {
  return { pathname: "/token/[address]", params: { address, section: "safety", ...source } } as const;
}
