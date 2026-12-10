// node --test mods/board/engine/observe.test.mjs
// The engine's records of what happened to runs and tasks (observe, contexts).
import test from "node:test";
import assert from "node:assert/strict";
import { endReason, waitWhy, runStep, waitStep, scanTranscript } from "./engine.mjs";

test("end reasons: a result, the old exit words, and free text kept as a note", () => {
  assert.deepEqual(endReason({ result: { action: "done" }, exit: "result" }), { reason: "result" });
  assert.deepEqual(endReason({ exit: "gone" }), { reason: "gone" });
  assert.deepEqual(endReason({ exit: "limit-switch" }), { reason: "limit-switch" });
  assert.deepEqual(endReason({ exit: "stopped" }), { reason: "stopped" });
  assert.deepEqual(endReason({ exit: "reassigned" }), { reason: "reassigned" });
  assert.deepEqual(endReason({ exit: "moved to Backlog" }), { reason: "moved", note: "moved to Backlog" });
  assert.deepEqual(endReason({ exit: "keychain unlocked, restart" }), { reason: "restart", note: "keychain unlocked, restart" });
  assert.deepEqual(endReason({ exit: "answered: option 2" }), { reason: "answered", note: "answered: option 2" });
  assert.deepEqual(endReason({ exit: null }), { reason: "other" });
});

test("why a task waits, from the engine's own lines", () => {
  assert.equal(waitWhy("Waits: mini is busy (memory) before Bo starts"), "gate-memory");
  assert.equal(waitWhy("Waits: mini is busy (load 22.9 on 11 cores) before Bo starts"), "gate-load");
  assert.equal(waitWhy("Waits for the usage limit to reset at 3pm"), "limit");
  assert.equal(waitWhy('Waits for Bo, who works on "Drag"'), "member");
  assert.equal(waitWhy('Waits for "Plan" (In progress) before Cy starts'), "deps");
  assert.equal(waitWhy('Waits for "X", which works in the same folder.'), "folder");
  assert.equal(waitWhy("Waits for Bo to start (a hand-off that had not started)"), "queue");
  assert.equal(waitWhy(null), "queue");
});

test("run events: each flag records its start and its end once", () => {
  const a = runStep(undefined, { asked: true, prompt: false, stall: false, slot: false, limit: null }, 1);
  assert.deepEqual(a.events, [{ at: 1, kind: "asked" }]);
  const same = runStep(a.seen, { asked: true, prompt: false, stall: false, slot: false, limit: null }, 2);
  assert.deepEqual(same.events, []);
  const b = runStep(a.seen, { asked: false, prompt: false, stall: true, slot: false, limit: { program: "claude", until: "3pm" } }, 3);
  assert.deepEqual(b.events, [{ at: 3, kind: "answered" }, { at: 3, kind: "stall" }, { at: 3, kind: "limit", program: "claude", until: "3pm" }]);
  const c = runStep(b.seen, { asked: false, prompt: false, stall: false, slot: false, limit: null }, 4);
  assert.deepEqual(c.events.map((e) => e.kind), ["stall-cleared", "limit-cleared"]);
});

test("task waits: open, change reason, close", () => {
  assert.equal(waitStep([], false, "queue", null, 1), null);
  const w1 = waitStep([], true, "member", 'Waits for Bo, who works on "Drag"', 10);
  assert.deepEqual(w1, [{ from: 10, to: null, why: "member", text: 'Waits for Bo, who works on "Drag"' }]);
  assert.equal(waitStep(w1, true, "member", "again", 20), null);
  const w2 = waitStep(w1, true, "gate-memory", "Waits: mini is busy (memory)", 30);
  assert.deepEqual(w2.map((w) => [w.why, w.from, w.to]), [["member", 10, 30], ["gate-memory", 30, null]]);
  const w3 = waitStep(w2, false, "queue", null, 45);
  assert.deepEqual(w3.at(-1), { from: 30, to: 45, why: "gate-memory", text: "Waits: mini is busy (memory)" });
});

test("Claude transcripts: usage counted once per message, compactions with their numbers", () => {
  const lines = [
    { type: "assistant", timestamp: "2026-12-03T09:35:51.679Z", message: { id: "m1", usage: { input_tokens: 2, cache_creation_input_tokens: 15911, cache_read_input_tokens: 29787, output_tokens: 125 } } },
    { type: "assistant", timestamp: "2026-12-03T09:35:52.000Z", message: { id: "m1", usage: { input_tokens: 2, cache_creation_input_tokens: 15911, cache_read_input_tokens: 29787, output_tokens: 125 } } },
    { type: "user", message: { content: "a tool result that mentions usage" } },
    { type: "system", subtype: "compact_boundary", timestamp: "2026-12-03T10:53:41.213Z", compactMetadata: { trigger: "auto", preTokens: 215201, durationMs: 40761 } },
    { type: "assistant", timestamp: "2026-12-03T10:54:00.000Z", message: { id: "m2", usage: { input_tokens: 5, cache_creation_input_tokens: 20000, cache_read_input_tokens: 0, output_tokens: 10 } } },
  ].map((o) => JSON.stringify(o));
  // Read in two pieces, as the engine does once a minute.
  let acc = scanTranscript(lines.slice(0, 2).join("\n") + "\n", "claude", null);
  acc = scanTranscript(lines.slice(2).join("\n") + "\n", "claude", acc);
  assert.equal(acc.peak, 2 + 15911 + 29787);
  assert.equal(acc.last, 20005);
  assert.deepEqual(acc.tokens, { in: 2 + 15911 + 5 + 20000, cachedIn: 29787, out: 135 });
  assert.deepEqual(acc.compactions, [{ at: Date.parse("2026-12-03T10:53:41.213Z"), preTokens: 215201, ms: 40761, trigger: "auto" }]);
});

test("Codex transcripts: the context against the window, cumulative totals, compactions", () => {
  const tc = (input, cached, out, total, at) => JSON.stringify({ type: "event_msg", timestamp: at, payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: total, cached_input_tokens: cached, output_tokens: out },
    last_token_usage: { input_tokens: input }, model_context_window: 258400 } } });
  const text = [
    tc(70000, 60000, 100, 100000, "2026-12-09T18:00:00Z"),
    JSON.stringify({ type: "compacted", timestamp: "2026-12-09T18:01:00Z", payload: { message: "" } }),
    tc(30000, 90000, 300, 150000, "2026-12-09T18:02:00Z"),
  ].join("\n") + "\n";
  const acc = scanTranscript(text, "codex", null);
  assert.equal(acc.window, 258400);
  assert.equal(acc.peak, 70000);
  assert.equal(acc.last, 30000);
  assert.deepEqual(acc.tokens, { in: 60000, cachedIn: 90000, out: 300 });
  assert.deepEqual(acc.compactions, [{ at: Date.parse("2026-12-09T18:01:00Z"), preTokens: 70000, ms: null, trigger: "auto" }]);
});
