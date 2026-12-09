import { test } from "node:test";
import assert from "node:assert/strict";
import { NOTE_CLIP, clipNote, noteRef, compactTask, prLinksOf, handoffFor } from "./engine.mjs";

const long = (n, tail = "") => `${"word ".repeat(Math.ceil(n / 5))}`.slice(0, n) + tail;

test("short texts stay whole", () => {
  assert.equal(clipNote("short", "notes/x.md"), "short");
  assert.equal(clipNote(long(NOTE_CLIP), "notes/x.md").length, NOTE_CLIP);
});

test("a long text keeps its start and names its note", () => {
  const c = clipNote(long(2000), "notes/r1.handoff.md");
  assert.ok(c.length <= NOTE_CLIP + 40);
  assert.equal(noteRef(c), "notes/r1.handoff.md");
  assert.equal(clipNote(c, "notes/other.md"), c);
});

test("compactTask writes the whole texts and shortens in place", () => {
  const summary = long(1500, " see https://github.com/o/r/pull/42 at the end");
  const t = {
    id: "t1",
    runs: [{ id: "r1", member: "a", result: { action: "handoff", to: "b", summary } }, { id: "r2", result: { action: "done", summary: "ok" } }],
    history: [{ at: 1, text: "started" }, { at: 2, member: "a", text: `Ana → Bo: ${summary}` }, { at: 3, text: long(900) }],
  };
  const files = {};
  const write = (_t, name, _title, text) => { files[name] = text; return name; };
  assert.equal(compactTask(t, write), true);
  assert.equal(files["notes/r1.handoff.md"], summary);
  assert.equal(t.runs[0].result.note, "notes/r1.handoff.md");
  assert.deepEqual(t.runs[0].result.links, ["https://github.com/o/r/pull/42"]);
  assert.equal(t.history[1].note, "notes/r1.handoff.md");
  assert.equal(Object.keys(files).length, 2);
  assert.equal(files[t.history[2].note].length, 900);
  assert.equal(t.runs[1].result.summary, "ok");
  assert.equal(t.history[0].text, "started");
  assert.equal(compactTask(t, write), false);
  assert.deepEqual(prLinksOf(t).map((p) => p.number), [42]);
});

test("the brief's hand-off is the one that gave the member the task", () => {
  const ho = (id, member, to, note) => ({ id, member, result: { action: "handoff", to, summary: "s", ...(note ? { note } : {}) } });
  // Greg hands Ana a long round, Ana hands to Bo, Bo hands back to Ana briefly.
  const t = { runs: [ho("r1", "greg", "ana", "notes/r1.handoff.md"), ho("r2", "ana", "bo", null), ho("r3", "bo", "ana", null)] };
  assert.equal(handoffFor(t, "ana"), null);
  assert.equal(handoffFor({ runs: t.runs.slice(0, 1) }, "ana")?.id, "r1");
  // A run still going does not count; the last finished one does.
  assert.equal(handoffFor({ runs: [...t.runs.slice(0, 1), { id: "r9", member: "ana" }] }, "ana")?.id, "r1");
  assert.equal(handoffFor({ runs: t.runs.slice(0, 1) }, "bo"), null);
});
