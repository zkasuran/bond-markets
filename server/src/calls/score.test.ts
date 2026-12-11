import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { percent, callReturn, rankCallers } from "./score.js";
import type { StoredCall } from "./store.js";

const sample = JSON.parse(readFileSync(new URL("../../test/contracts/calls-verify.json", import.meta.url), "utf8"));

function row(wallet: string, close: string | null, direction = "up", sgtMint: string | null = null): StoredCall {
  return {
    ...sample, call: { ...sample.call, caller: wallet, direction }, sgtMint,
    entry: { ...sample.entry, priceUsd: "100" }, exit: close === null ? null : { ...sample.entry, priceUsd: close },
  };
}

test("rank resolved averages first, total calls second and unscored wallets behind losses", () => {
  const board = rankCallers([
    row("A", "90"), row("A", "80", "down"), row("B", "105", "up", "SGT"), row("B", null), row("B", null),
    row("C", "50", "down"), row("D", "120", "down"), row("E", null),
  ]);
  assert.deepEqual(board.map(({ rank, caller, calls, resolved, wins, hitRatePct, averageReturnPct, bestReturnPct }) =>
    [rank, caller, calls, resolved, wins, hitRatePct, averageReturnPct, bestReturnPct]), [
    [1, "C", 1, 1, 1, "100", "50", "50"],
    [2, "SGT", 3, 1, 1, "100", "5", "5"],
    [3, "A", 2, 2, 1, "50", "5", "20"],
    [4, "D", 1, 1, 0, "0", "-20", "-20"],
    [5, "E", 1, 0, 0, null, null, null],
  ]);
  assert.equal(board[1].wallet, "B");
});

test("rank and count wins using exact prices before rounding the displayed percentage", () => {
  const board = rankCallers([row("A", "100"), row("A", null), row("B", "100.000000000000000000000000000001")]);
  assert.deepEqual(board.map((g) => [g.caller, g.wins, g.averageReturnPct]), [["B", 1, "0"], ["A", 0, "0"]]);
  assert.equal(percent(callReturn("0.00000000000000000003", "0.00000000000000000001", "up")), "-66.66666667");
  assert.equal(percent(callReturn("2", "0", "down")), "100");
});
