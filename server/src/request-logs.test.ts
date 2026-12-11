import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "./index.js";
import { config } from "./config.js";

test("request logs keep route names and status without device or request data", async (t) => {
  const marker = randomUUID();
  const previous = config.bondBearer;
  config.bondBearer = marker;
  t.after(() => { config.bondBearer = previous; });
  let logs = "";
  const app = await buildApp({ logStream: { write(line: string) { logs += line; } } });
  t.after(() => app.close());
  t.mock.method(globalThis, "fetch", async () => { throw new Error(marker); });

  await app.inject(`/health?note=${marker}`);
  await app.inject(`/not-a-route/${marker}`);
  await app.inject(`/v1/market/wallet/${marker}/pnl`);
  await app.inject({ method: "POST", url: "/v1/chat/completions", headers: { authorization: `Bearer ${marker}` },
    payload: { messages: [{ role: "user", content: marker }] } });

  assert.ok(!logs.includes(marker), "request data appeared in the access or error log");
  const entries = logs.trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(entries.some((e) => e.req?.url === "/v1/market/wallet/:address/pnl" && e.res?.statusCode === 401));
  assert.ok(entries.some((e) => e.req?.url === "/v1/chat/completions" && e.res?.statusCode === 502));
});
