import quote from "../../../../server/test/contracts/market-token.json";
import { generateKeypair } from "../../identity/keys";
import { verifyNode } from "../../identity/sign";
import { readMarketToken } from "../../market/contracts";
import { createSignedNode } from "../../state/engine";
import { MemoryStorage } from "../../store/memory";
import { isType, isValidPayload } from "../messages";
import { tokenCardSnapshot } from "../token-card";

const response = readMarketToken(quote);
const snapshot = tokenCardSnapshot(response)!;

it("signs the exact quote and its observation time into the room log", async () => {
  expect(snapshot).toEqual({
    address: quote.token.address, symbol: quote.token.symbol, snapshotPriceUsd: quote.token.priceUsd, snapshotAt: quote.asOf,
  });
  const { did, secretKey } = generateKeypair();
  const node = createSignedNode({
    roomId: "room", parentId: "parent", lamport: 4, author: { did, kind: "human", displayName: "Mira" },
    type: "token_card", payload: { ...snapshot, body: "Look at $JUP" },
  }, secretKey);
  const wire = JSON.parse(JSON.stringify(node));
  expect(isType(wire, "token_card")).toBe(true);
  expect(verifyNode(wire)).toBe("verified");
  const log = new MemoryStorage();
  for (const change of [
    { snapshotPriceUsd: snapshot.snapshotPriceUsd + "1" }, { snapshotAt: new Date(0).toISOString() },
    { symbol: "JupUSD" }, { address: quote.token.topPool.address }, { body: "Edited" },
  ]) {
    const altered = { ...wire, payload: { ...wire.payload, ...change } };
    expect(verifyNode(altered)).toBe("tampered");
    await log.append(altered);
  }
  expect(await log.nodesForRoom("room")).toEqual([]);
  await log.append(wire);
  expect(await log.nodesForRoom("room")).toEqual([wire]);
});

it.each([
  { address: "not a mint" }, { symbol: "" }, { snapshotPriceUsd: 1 }, { snapshotPriceUsd: "-1" },
  { snapshotPriceUsd: "1e10" }, { snapshotPriceUsd: "NaN" }, { snapshotAt: "yesterday" },
  { snapshotAt: "2026-02-30T00:00:00.000Z" }, { mentions: [1] }, { body: {} },
  { snapshotSpark: ["0.2", "NaN"] }, { snapshotSpark: [snapshot.snapshotPriceUsd] },
  { snapshotSpark: Array(25).fill(snapshot.snapshotPriceUsd) }, { snapshotSpark: ["1", "2"] },
])("keeps a malformed token card inert: %j", (change) => {
  expect(isValidPayload("token_card", { ...snapshot, ...change })).toBe(false);
});

it("requires a fresh quote with a symbol and a USD price before offering a receipt", () => {
  expect(tokenCardSnapshot({ ...response, stale: true })).toBeNull();
  expect(tokenCardSnapshot({ ...response, token: { ...response.token, priceUsd: null } })).toBeNull();
  expect(tokenCardSnapshot({ ...response, token: { ...response.token, symbol: null } })).toBeNull();
  const fetchedLater = { ...response, fetchedAt: "2026-12-11T12:30:05.000Z" };
  expect(tokenCardSnapshot(fetchedLater)?.snapshotAt).toBe(response.asOf);
});
