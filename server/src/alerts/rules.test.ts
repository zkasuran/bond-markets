import assert from "node:assert/strict";
import test from "node:test";
import { COINGECKO_MINTS } from "../../test/helpers/fake-coingecko.js";
import { matchRule, MINUTE, parseRule, type AlertRule, type Sample } from "./rules.js";

const input = { room: "crew", token: COINGECKO_MINTS.jup, kind: "move_pct", threshold: "10", windowMinutes: 5 };
const rule: AlertRule = { ...parseRule(input), id: "test", createdAt: new Date(0).toISOString() };
const point = (minutes: number, priceUsd: string, liquidityUsd: string | null = null): Sample => ({ at: minutes * MINUTE, priceUsd, liquidityUsd });

test("a move checks both directions and the inclusive window edge", () => {
  const dip = point(1, "0.00000000000000000040");
  const recovery = point(6, "0.00000000000000000044");
  assert.deepEqual(matchRule(rule, recovery, [point(0, recovery.priceUsd), dip, point(5, recovery.priceUsd)]), { active: true, reference: dip });
  assert.equal(matchRule(rule, { ...recovery, at: recovery.at + 1 }, [dip])?.active, false);
  assert.equal(matchRule(rule, point(7, "0.000000000000000000396"), [recovery])?.active, true);
  assert.equal(matchRule(rule, point(7, "0.0000000000000000003960000000001"), [recovery])?.active, false);
  assert.equal(matchRule(rule, recovery, [point(5, "0")])?.active, false);
});

test("liquidity uses the highest positive reserve in the window and preserves unknowns", () => {
  const drop: AlertRule = { ...rule, kind: "liquidity_drop_pct" };
  const history = [point(1, "2", "98"), point(2, "2", "100"), point(3, "2", null)];
  assert.deepEqual(matchRule(drop, point(4, "1", "90"), history), { active: true, reference: history[1] });
  assert.equal(matchRule(drop, point(4, "1"), history), null);
  assert.equal(matchRule(drop, point(4, "1", "101"), history)?.active, false);
  assert.equal(matchRule(drop, point(4, "1", "0"), history)?.active, true);
});

test("rule validation bounds windows, mints, rooms and decimal input", () => {
  for (const edit of [{ owner: "other" }, { room: " " }, { room: "r".repeat(129) }, { token: "abc" }, { threshold: 5 },
    { threshold: "1e2" }, { threshold: "0.00" }, { threshold: "1".repeat(257) }, { kind: "constructor" }, { windowMinutes: 0 },
    { windowMinutes: 61 }, { windowMinutes: 0.5 }, { kind: "liquidity_drop_pct", threshold: "100.01" }, { kind: "price_above" }]) {
    assert.throws(() => parseRule({ ...input, ...edit }), { statusCode: 400 });
  }
  assert.equal(parseRule({ ...input, kind: "liquidity_drop_pct", windowMinutes: undefined }).windowMinutes, 60);
});
