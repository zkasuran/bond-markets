import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { base58Encode } from "../agent/skills.js";
import { CallStore, MAX_CALLS_PER_ROOM, type StoredCall } from "./store.js";

const sample = JSON.parse(readFileSync(new URL("../../test/contracts/calls-verify.json", import.meta.url), "utf8"));

test("bounded durable call records preserve entries, settlements and late attestations across writers", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bond-call-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CallStore(dir);
  const other = new CallStore(dir);
  const first: StoredCall = { ...sample, exit: null };
  const room = first.call.room;
  for (let i = 0; i < MAX_CALLS_PER_ROOM; i++) store.put({ ...first, signature: i ? base58Encode(randomBytes(64)) : first.signature });
  assert.equal(other.list(room).length, MAX_CALLS_PER_ROOM);
  assert.throws(() => other.put({ ...first, signature: base58Encode(randomBytes(64)) }), { code: "store_full" });
  const competing = { ...first, call: { ...first.call, room: "another" } };
  assert.throws(() => other.put(competing), { code: "signature_conflict" });
  const close = { ...first.entry, priceUsd: "80" };
  store.settle(room, new Map([[first.signature, close]]));
  other.put({ ...first, sgtMint: first.call.token });
  other.settle(room, new Map([[first.signature, { ...close, priceUsd: "90" }]]));
  const restored = new CallStore(dir).find(first)!;
  assert.deepEqual(restored.exit, close);
  assert.equal(restored.sgtMint, first.call.token);
  assert.equal(readdirSync(join(dir, "calls")).length, MAX_CALLS_PER_ROOM + 2);

  // A corrupt next record is never replaced with a new entry.
  const damaged = join(dir, "calls", `${MAX_CALLS_PER_ROOM + 2}.json`);
  writeFileSync(damaged, "incomplete", { mode: 0o600 });
  assert.throws(() => store.find(first));
  assert.equal(readFileSync(damaged, "utf8"), "incomplete");
});
