// The watchdog's pure parts: which events it hears about, how they read, and
// that it never takes part in hand-offs.
import test from "node:test";
import assert from "node:assert/strict";
import { watchKind, watchPrKey, watchKey, watchMessage, BOARD_EVENT, isWatchdog, watchdogOf, handoffTargets } from "./engine.mjs";

const team = [
  { id: "a", name: "Ana", role: "Planner", handoffs: ["b"] },
  { id: "b", name: "Bo", role: "Builder", handoffs: ["c", "w"] },
  { id: "c", name: "Cy", role: "Reviewer", handoffs: ["b"] },
  { id: "w", name: "Wes", role: "Watchdog", handoffs: [] },
];

test("the watchdog is found by its role", () => {
  assert.equal(watchdogOf(team).name, "Wes");
  assert.equal(isWatchdog(team[0]), false);
  assert.equal(watchdogOf(team.slice(0, 3)), null);
});

test("nobody hands off to the watchdog, even when listed", () => {
  assert.deepEqual(handoffTargets(team[1], team).map((m) => m.name), ["Cy", "Ana"]);
});

test("the stops it hears about, and the ones it does not", () => {
  assert.equal(watchKind("Ana needs you: Second escalation.", team), "blocked");
  assert.equal(watchKind("Bo and Cy handed this back and forth 6 times in a row. Read the notes.", team), "loop");
  assert.equal(watchKind("Tess ended without writing a result", team), "noresult");
  assert.equal(watchKind("Could not start Cy: 20 finished runs already: start it again by hand.", team), "runlimit");
  assert.equal(watchKind("Wes needs you: x", team), null);
  assert.equal(watchKind("Bo hit the usage limit and stopped.", team), null);
  assert.equal(watchKind(null, team), null);
});

test("a stop's key follows its note and run; a PR key follows the PR's state", () => {
  assert.notEqual(watchKey("Ana needs you: x", "r1"), watchKey("Ana needs you: x", "r2"));
  const pr = (extra = {}) => ({ number: 7, state: "OPEN", draft: true, review: null, merge: "BLOCKED", reviews: 0, ...extra });
  const t = { column: "review", attention: null, runs: [], prs: [pr()] };
  const k = watchPrKey(t);
  assert.match(k, /^pr:/);
  assert.notEqual(watchPrKey({ ...t, prs: [pr({ review: "APPROVED", reviews: 1 })] }), k);
  assert.equal(watchPrKey({ ...t, column: "doing" }), null);
  assert.equal(watchPrKey({ ...t, prs: [pr({ state: "CLOSED" })] }), null);
});

test("a message is marked as a board event and says that it is not the person", () => {
  const m = watchMessage([{ text: "one" }, { text: "two" }], Date.UTC(2026, 11, 11, 12, 0));
  assert.ok(m.startsWith(BOARD_EVENT));
  assert.match(m, /2 changes/);
  assert.match(m, /not instructions from the person/);
  assert.match(m, /1\. one\n\n2\. two/);
});
