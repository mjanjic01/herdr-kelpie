import { test } from "node:test";
import assert from "node:assert/strict";
import { timelineLayout, waitsOf, limitsOf, gapsOf, gapKind, span, GAP_CUT } from "./timeline.js";

const MIN = 60000;
const T0 = Date.parse("2026-12-09T09:00:00Z");

test("bars never overlap, however short the runs", () => {
  // Like task kcf169pmxfzexuw: one-minute runs right before long ones.
  const runs = [
    { id: "a", started: T0, ended: T0 + MIN },
    { id: "b", started: T0 + MIN, ended: T0 + 20 * MIN },
    { id: "c", started: T0 + 20 * MIN, ended: T0 + 21 * MIN },
    { id: "d", started: T0 + 21 * MIN },
  ];
  const l = timelineLayout(runs, T0 + 22 * MIN, 500);
  for (let i = 1; i < l.bars.length; i++) assert.ok(l.bars[i].x >= l.bars[i - 1].x + l.bars[i - 1].w, `bar ${i} overlaps`);
  assert.ok(l.bars.every((b) => b.w >= 10));
  assert.ok(Math.abs(l.bars.at(-1).x + l.bars.at(-1).w - 497) < 1);
});

test("a long wait becomes a break; overlapping runs get their own lane", () => {
  const l = timelineLayout([
    { id: "a", started: T0, ended: T0 + 30 * MIN },
    { id: "b", started: T0 + 10 * MIN, ended: T0 + 40 * MIN },
    { id: "c", started: T0 + 14 * 60 * MIN, ended: T0 + 15 * 60 * MIN },
  ], T0, 600);
  assert.equal(l.lanes, 2);
  assert.equal(l.bars[1].lane, 1);
  assert.equal(l.breaks.length, 1);
  assert.equal(l.breaks[0].ms, 14 * 60 * MIN - 40 * MIN);
  assert.ok(l.ticks.length >= 2);
  assert.deepEqual(timelineLayout([], T0, 300).bars, []);
  assert.equal(timelineLayout([{ id: "x", started: T0, ended: T0 + MIN }, { id: "y", started: T0 + MIN + GAP_CUT, ended: T0 + 2 * MIN + GAP_CUT }], T0, 300).breaks.length, 0);
});

test("waiting for the person: from the question to the answer", () => {
  const run = { member: "ana", started: T0, ended: T0 + 10 * MIN };
  const history = [
    { at: T0, member: "ana", text: "Ana (Planner) started" },
    { at: T0 + MIN, member: "ana", text: "Ana is blocked: which way?" },
    { at: T0 + 2 * MIN, member: "bo", text: "Closed Bo's idle session" },
    { at: T0 + 9 * MIN, member: null, text: "You: this way" },
  ];
  assert.deepEqual(waitsOf(run, history), [[T0 + MIN, T0 + 9 * MIN]]);
  const l = timelineLayout([{ id: "r", ...run, waits: waitsOf(run, history) }], T0, 400);
  const w = l.bars[0].waits[0];
  assert.ok(w.w > l.bars[0].w * 0.7 && w.x > 0);
});

test("durations read short", () => {
  assert.equal(span(20000), "20s");
  assert.equal(span(12 * MIN), "12 min");
  assert.equal(span(185 * MIN), "3 h 5 min");
  assert.equal(span(52 * 60 * MIN), "2 d 4 h");
});

test("a run at its usage limit: the time from the limit to the move", () => {
  const first = { id: "r1", member: "ana", program: "claude", started: T0, ended: T0 + 20 * MIN, exit: "limit-switch", limit: { seen: T0 + 12 * MIN, until: "3pm" } };
  const second = { id: "r2", member: "ana", program: "codex", started: T0 + 20 * MIN, ended: T0 + 30 * MIN, takesOver: "r1" };
  assert.deepEqual(limitsOf(first), [[T0 + 12 * MIN, T0 + 20 * MIN]]);
  assert.deepEqual(limitsOf(second), []);
  const l = timelineLayout([{ ...first, limits: limitsOf(first) }, second], T0, 400);
  const lim = l.bars[0].limits[0];
  // About the last 8 of 20 minutes.
  assert.ok(lim.x > l.bars[0].w * 0.5 && lim.x + lim.w <= l.bars[0].w + 1);
  assert.ok(l.bars[1].x >= l.bars[0].x + l.bars[0].w);
});

test("gaps between runs and why", () => {
  const runs = [
    { id: "a", started: T0, ended: T0 + 5 * MIN },
    { id: "b", started: T0 + 12 * MIN, ended: T0 + 20 * MIN },
    { id: "c", started: T0 + 20 * MIN + 10000, ended: T0 + 30 * MIN },
    { id: "d", started: T0 + 40 * MIN, ended: T0 + 45 * MIN },
  ];
  const history = [
    { at: T0 + 5 * MIN, text: "Waits: homeshed is busy (memory) before Bo starts" },
    { at: T0 + 30 * MIN, text: "Ana → Bo: done" },
  ];
  const gaps = gapsOf(runs, history);
  // A short gap is skipped; an unexplained one stays plain.
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].kind, "busy");
  assert.equal(gaps[0].label, "machine busy (memory)");
  assert.equal(gapKind("Waits for Bo, who works on \"x\"").label, "Bo busy");
  assert.equal(gapKind('Waits for "Other task" (In progress) before Bo starts').kind, "deps");
  assert.equal(gapKind("Started by hand after 20 finished runs: the run limit counts again from here").kind, "runlimit");
  const l = timelineLayout(runs, T0, 500, { gaps });
  const g = l.gaps[0];
  // It sits between the first bar's end and the second bar's start.
  assert.ok(g.x >= l.bars[0].x + l.bars[0].w && g.x + g.w <= l.bars[1].x + 1);
});
