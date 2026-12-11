export function tokenSafetyRoute(address: string) {
  return { pathname: "/token/[address]", params: { address, section: "safety" } } as const;
}
