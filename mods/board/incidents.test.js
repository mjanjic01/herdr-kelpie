import { test } from "node:test";
import assert from "node:assert/strict";
import { incidentsOf, totals, MIN_MS } from "./incidents.js";

const M = 60000;
const T = 1_800_000_000_000;
const run = (id, member, s, e, result = { action: "handoff" }) => ({ id, member, program: "claude", started: T + s * M, ended: e == null ? null : T + e * M, result: e == null ? null : result });

test("a question to the person counts until the answer", () => {
  const t = { id: "k1", column: "review", runs: [run("r1", "planner", 0, 40)], history: [
    { at: T + 5 * M, member: "planner", text: "Ana (Planner) is blocked: Which database?" },
    { at: T + 30 * M, member: null, text: "You: Postgres." },
  ] };
  const [x] = incidentsOf(t, T, T + 60 * M);
  assert.equal(x.kind, "you");
  assert.equal(x.ms, 25 * M);
  assert.equal(x.text, "Which database?");
});

test("a gap between runs takes the reason the engine wrote", () => {
  const t = { id: "k2", column: "doing", runs: [run("r1", "planner", 0, 10), run("r2", "builder", 40, null)], history: [
    { at: T + 10 * M, member: "builder", text: "Waits: mini is busy (memory) before Bo starts" },
  ] };
  const list = incidentsOf(t, T, T + 60 * M);
  assert.deepEqual(list.map((x) => [x.kind, x.member, x.ms]), [["busy", "builder", 30 * M]]);
});

test("a hand-off gap without a reason is idle, a short one is no incident", () => {
  const t = { id: "k3", column: "review", runs: [run("r1", "planner", 0, 10), run("r2", "builder", 25, 30), run("r3", "reviewer", 32, 40, { action: "done" })], history: [] };
  const list = incidentsOf(t, T, T + 60 * M);
  assert.deepEqual(list.map((x) => [x.kind, x.ms]), [["idle", 15 * M]]);
});

test("a task waiting now in In progress counts to now", () => {
  const t = { id: "k4", column: "doing", assignee: "builder", wait: 'Waits for Bo, who works on "Drag"', runs: [run("r1", "planner", 0, 10)], history: [] };
  const [x] = incidentsOf(t, T, T + 50 * M);
  assert.equal(x.kind, "member");
  assert.equal(x.ms, 40 * M);
});

test("stalls last until the run ends; failures and setup problems are instants", () => {
  const t = { id: "k5", column: "review", runs: [run("r1", "tester", 0, 30, null)], history: [
    { at: T + 2 * M, member: "tester", text: "Secret TOKEN could not be read: The login Keychain is locked (Unable to obtain authorization)" },
    { at: T + 10 * M, member: "tester", text: "Tess stopped without writing a result. Peek at what it said, then answer it or Nudge." },
    { at: T + 30 * M, member: "tester", text: "Tess ended without a result" },
  ] };
  const list = incidentsOf(t, T, T + 60 * M);
  assert.deepEqual(list.map((x) => [x.kind, x.ms]), [["failed", 0], ["stall", 20 * M], ["setup", 0]]);
  assert.equal(list[1].text, "Tess stopped without writing a result.");
  assert.equal(list[2].text, "Secret TOKEN could not be read: The login Keychain is locked");
});

test("incidents that ended before the window are left out; totals sum per kind", () => {
  const t = { id: "k6", column: "review", runs: [run("r1", "planner", 0, 10), run("r2", "builder", 30, 40), run("r3", "reviewer", 60, 70)], history: [] };
  const all = incidentsOf(t, T, T + 80 * M);
  assert.equal(all.length, 2);
  assert.equal(incidentsOf(t, T + 45 * M, T + 80 * M).length, 1);
  assert.deepEqual(totals(all), [{ kind: "idle", count: 2, ms: 40 * M }]);
  assert.ok(MIN_MS >= M);
});

test("a run with events: exact waits for the person, permission prompts and limits; history is not counted twice", () => {
  const r = { ...run("r1", "builder", 0, 60), events: [
    { at: T + 5 * M, kind: "asked" }, { at: T + 25 * M, kind: "answered" },
    { at: T + 30 * M, kind: "prompt" }, { at: T + 40 * M, kind: "prompt-cleared" },
    { at: T + 45 * M, kind: "limit", program: "claude", until: "3pm" },
  ] };
  const t = { id: "k7", column: "review", runs: [r], history: [
    { at: T + 5 * M, member: "builder", text: "Bo (Builder) is blocked: Which API?" },
    { at: T + 20 * M, member: null, text: "You: v2." },
  ] };
  const list = incidentsOf(t, T, T + 90 * M);
  assert.deepEqual(list.map((x) => [x.kind, x.ms]), [["limit", 15 * M], ["you", 10 * M], ["you", 20 * M]]);
  assert.equal(list[2].text, "Which API?");
  assert.equal(list[1].text, "Waited in its terminal for a question or a permission");
  assert.equal(list[0].text, "at the claude usage limit (reset 3pm)");
});

test("recorded task waits replace the guessed gaps; compactions are always listed", () => {
  const r1 = { ...run("r1", "planner", 0, 10), context: { compactions: [{ at: T + 4 * M, preTokens: 215201, ms: 40000, trigger: "auto" }] } };
  const t = { id: "k8", column: "doing", assignee: "builder", runs: [r1, run("r2", "builder", 40, null)], history: [],
    waits: [{ from: T + 10 * M, to: T + 25 * M, why: "gate-memory", text: "Waits: mini is busy (memory) before Bo starts" },
            { from: T + 25 * M, to: T + 40 * M, why: "member", text: 'Waits for Bo, who works on "Drag"' }] };
  const list = incidentsOf(t, T, T + 60 * M);
  assert.deepEqual(list.map((x) => [x.kind, x.ms]), [["member", 15 * M], ["busy", 15 * M], ["compact", 40000]]);
  assert.equal(list[2].text, "Context compacted at 215k tokens (auto)");
});
