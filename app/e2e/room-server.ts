import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

interface RoomServer {
  gateway: string;
  land(wire: string): Promise<string>;
  sample(price: "low" | "high"): Promise<string>;
}

/** Give Expo and Fastify their usual runtimes. The child inherits no service credentials. */
export async function withRoomServer(wallet: string, story: (server: RoomServer) => Promise<void>) {
  const serverDir = resolve(__dirname, "../../server");
  const state = await mkdtemp(join(tmpdir(), "bond-room-story-"));
  const child = fork(join(serverDir, "test/helpers/room-story.ts"), [wallet], {
    cwd: state,
    env: { PATH: process.env.PATH, TMPDIR: tmpdir(), DATA_DIR: state },
    execArgv: ["--import", require.resolve("tsx", { paths: [serverDir] })],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const stopped = new AbortController();
  const closed = once(child, "close").then(() => stopped.abort());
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
    await story({ gateway, land: (wire) => step({ wire }), sample: (price) => step({ sample: price }) });
  } finally {
    if (child.connected) child.disconnect();
    const timeout = setTimeout(() => child.kill(), 5000);
    try { await closed; } finally {
      clearTimeout(timeout);
      await rm(state, { force: true, recursive: true });
    }
  }
}
