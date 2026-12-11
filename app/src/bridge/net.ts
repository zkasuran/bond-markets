// A fetch that can stream a response body. React Native's built-in fetch cannot, so
// on device we use expo/fetch (WinterCG fetch with streaming). Under Node and in tests
// the global fetch already streams. Tests can inject a fake with setFetchImpl.
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: "error";
  },
) => Promise<Response>;

let injected: FetchLike | null = null;

/** Override the fetch used by adapters. For tests. */
export function setFetchImpl(f: FetchLike | null): void {
  injected = f;
}

export function getStreamingFetch(): FetchLike {
  const transport = streamingTransport();
  return (url, init) => transport(url, { ...init, redirect: "error" });
}

function streamingTransport(): FetchLike {
  if (injected) return injected;
  try {
    // expo/fetch streams response bodies on native and web
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expoFetch = (require("expo/fetch") as { fetch: FetchLike }).fetch;
    if (typeof expoFetch === "function") return expoFetch;
  } catch {
    // fall through to global fetch (Node, web)
  }
  const g = (globalThis as { fetch?: FetchLike }).fetch;
  if (!g) throw new Error("No fetch implementation available");
  return g;
}

/** Join a base URL and a path without doubling slashes. */
export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}

/** The first-party Bond API root, including /v1. */
export function bondGatewayBaseUrl(): string {
  const base = (process.env.EXPO_PUBLIC_BOND_GATEWAY ?? "http://localhost:8080/v1").trim().replace(/\/+$/, "");
  if (!httpGateway(base)) throw new Error("Check the Bond server address and try again.");
  return base;
}

/** Use Expo's WHATWG URL parser for the same authority the transport will use. */
export function httpGateway(value: string): URL | null {
  if (typeof value !== "string" || value.length > 2048 || !/^https?:\/\//i.test(value) || /[\s\\@?#\p{Cc}]/u.test(value)) return null;
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.hostname === "169.254.169.254" || (url.protocol !== "https:" && !local)) return null;
    return url;
  } catch {
    return null;
  }
}

export function allowBearer(baseUrl: string): boolean {
  return httpGateway(baseUrl) !== null;
}

export function isBondBridge(baseUrl: string): boolean {
  const target = httpGateway(baseUrl);
  return target !== null && target.origin === new URL(bondGatewayBaseUrl()).origin;
}
