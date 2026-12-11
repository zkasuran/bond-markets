import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { arrayBuffer } from "node:stream/consumers";
import type { FetchLike } from "../src/bridge/net";

interface RoomServer {
  gateway: string;
  send: FetchLike;
  land(wire: string): Promise<string>;
  sample(price: "low" | "high"): Promise<string>;
}

// Expo's native fetch needs Android. Use a real HTTP socket in Jest and preserve
// the status, headers and bytes that the app's response readers consume.
function loopbackFetch(gateway: string): FetchLike {
  return async (url, init) => {
    if (!url.startsWith(`${gateway}/`)) throw new Error("The phone requested a different gateway.");
    const signal = init?.signal ?? AbortSignal.timeout(30_000);
    const req = request(url, { method: init?.method, headers: init?.headers, signal });
    const received = once(req, "response");
    req.end(init?.body);
    const [res] = await received as [IncomingMessage];
    const headers = new Headers();
    for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
    return new Response(await arrayBuffer(res), { status: res.statusCode, headers });
  };
}

/** Give Expo and Fastify their usual runtimes. The child inherits no service credentials. */
export async function withRoomServer(wallet: string, story: (server: RoomServer) => Promise<void>) {
  const serverDir = resolve(__dirname, "../../server");
  const state = await mkdtemp(join(tmpdir(), "bond-room-story-"));
  const child = fork(join(serverDir, "test/helpers/room-story.ts"), [wallet], {
    cwd: state,
    env: { NODE_ENV: "test", PATH: process.env.PATH, TMPDIR: tmpdir(), DATA_DIR: state },
    execArgv: ["--import", require.resolve("tsx", { paths: [serverDir] })],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const stopped = new AbortController();
  const closed = once(child, "exit").then(() => stopped.abort());
  async function reply() {
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(60_000)]);
    const [value] = await once(child, "message", { signal });
    if (typeof value !== "string") throw new Error("Unexpected room fixture reply.");
    return value;
  }
  function step(message: { wire: string } | { sample: "low" | "high" }) {
    const result = reply();
    child.send(message);
    return result;
  }
  try {
    const gateway = await reply();
    await story({ gateway, send: loopbackFetch(gateway), land: (wire) => step({ wire }), sample: (price) => step({ sample: price }) });
  } finally {
    if (child.connected) child.disconnect();
    const timeout = setTimeout(() => child.kill(), 5000);
    try { await closed; } finally {
      clearTimeout(timeout);
      await rm(state, { force: true, recursive: true });
    }
  }
}
