// Incidents: the times a task did not move on, and why, read from its runs and
// history (tested in incidents.test.js). The Team tab lists them under the
// chart and sums them per kind, so it shows where a board loses time.
//
// Kinds, each from what the engine records:
//   you       an agent asked the person (a "is blocked:" line), until the answer
//   busy      the load gate held the next start (machine short of memory or cores)
//   member    the next member worked on another task
//   deps      the task waited for other tasks
//   limit     a usage limit: a run sat at it, or the next start waited for it
//   runlimit  the run limit stopped the task until the person started it again
//   stall     an agent had not started, or stopped without writing a result
//   idle      a hand-off waited with no reason recorded (Autopilot off, a restart)
//   failed    a run ended without a result (an instant: no length)
//   setup     a secret could not be read or is not set (an instant)
//   slot      a run waited for a browser slot
//   folder    a new task waited for a folder another task works in
//   compact   the agent's context was full and compacted (always listed)
// Since the engine records them, a run's events (asked/answered,
// prompt/prompt-cleared, stall, limit, slot) and a task's waits give exact
// times; older runs fall back to their history lines.
import { gapKind, waitsOf, limitsOf } from "./timeline.js";

export const KINDS = {
  you: { label: "Waited for you", color: "blocked" },
  busy: { label: "Machine busy", color: "muted" },
  member: { label: "Member busy", color: "ansi3" },
  deps: { label: "Dependencies", color: "ansi4" },
  limit: { label: "Usage limit", color: "muted" },
  runlimit: { label: "Run limit", color: "ansi5" },
  stall: { label: "Stalled", color: "blocked" },
  idle: { label: "No reason recorded", color: "dim" },
  failed: { label: "Run failed", color: "blocked" },
  setup: { label: "Setup problem", color: "ansi1" },
  slot: { label: "Browser slot", color: "ansi6" },
  folder: { label: "Same folder", color: "ansi4" },
  compact: { label: "Context compacted", color: "ansi5" },
};
// Listed however short: instants, and compactions (they last seconds).
export const INSTANT = new Set(["failed", "setup", "compact"]);
const WAIT_KINDS = { "gate-memory": "busy", "gate-load": "busy", limit: "limit", member: "member", deps: "deps", folder: "folder", slot: "slot", queue: "idle" };

// Spans inside a run from its events: { you, stall, limit, slot }, each
// [[start, end, event]]. A span still open ends at the run's end, else now.
export function runSpans(r, now = Date.now()) {
  const out = { you: [], stall: [], limit: [], slot: [] };
  const into = { asked: "you", prompt: "you", stall: "stall", limit: "limit", slot: "slot" };
  const closes = { answered: "asked", "prompt-cleared": "prompt", "stall-cleared": "stall", "limit-cleared": "limit", "slot-cleared": "slot" };
  const open = {};
  for (const e of r.events ?? []) {
    if (into[e.kind]) { if (!open[e.kind]) open[e.kind] = e; }
    else if (closes[e.kind] && open[closes[e.kind]]) {
      const s0 = open[closes[e.kind]];
      out[into[s0.kind]].push([s0.at, e.at, s0]);
      delete open[closes[e.kind]];
    }
  }
  const end = r.end?.at ?? r.ended ?? now;
  for (const s0 of Object.values(open)) out[into[s0.kind]].push([s0.at, end, s0]);
  return out;
}
// The time a run waited for the person and sat at a usage limit, for the chart:
// from its events when it has them, else from its history.
export const youSpans = (r, hist, now = Date.now()) => (r.events?.length ? runSpans(r, now).you.map(([a, z]) => [a, z]) : waitsOf(r, hist));
export const limitSpans = (r, now = Date.now()) => (r.events?.length ? runSpans(r, now).limit.map(([a, z]) => [a, z]) : limitsOf(r));
export const MIN_MS = 5 * 60000; // shorter waits are normal work, not incidents

// Plain text tests where every history line is asked: a regex costs several times as much here.
const isStall = (s) => s.includes(" has not started") || s.includes(" stopped without writing a result") || s.includes(" shows no status and its screen has not changed");
const isFailed = (s) => s.includes(" ended without a result");
const SETUP = /^Secret \S+ (could not be read|is not set on this machine)/;

// The app stops a render that takes too long (between 50 and 100 ms), and the
// Team tab asks for every task's incidents on every redraw. So what ended before
// the window (`from`) is skipped by comparing times, before any text is read.
const runReaches = (r, from) => !r.ended || r.ended >= from || r.end?.at >= from || (r.events ?? []).some((e) => e.at >= from);
function reaches(t, from) {
  return t.column === "doing" // it can be waiting now
    || (t.runs ?? []).some((r) => r.started && (runReaches(r, from) || (r.context?.compactions ?? []).some((c) => c.at + (c.ms ?? 0) >= from)))
    || (t.waits ?? []).some((w) => !w.to || w.to >= from)
    || (t.history ?? []).some((h) => h.at >= from);
}

// The incidents of one task that end inside [from, now], newest first:
// { kind, task, member, start, end, ms, text }.
export function incidentsOf(t, from, now = Date.now(), minMs = MIN_MS) {
  if (!reaches(t, from)) return [];
  const runs = (t.runs ?? []).filter((r) => r.started).sort((a, b) => a.started - b.started);
  const hist = t.history ?? [];
  const out = [];
  const add = (kind, member, start, end, text) => {
    if (end < from) return;
    const ms = Math.max(0, end - start);
    if (!INSTANT.has(kind) && ms < minMs) return;
    out.push({ kind, task: t, member: member ?? null, start, end, ms, text: String(text ?? "").replace(/\s+/g, " ").trim() });
  };
  // Inside runs: the person was asked; the program was at its usage limit.
  const inRun = (at, member) => runs.find((r) => r.member === member && r.started <= at && (r.ended ?? now) >= at) ?? null;
  for (const r of runs) {
    if (!runReaches(r, from)) continue;
    if (r.events?.length) {
      const sp = runSpans(r, now);
      for (const [a, z, e] of sp.you) {
        const line = e.kind === "asked" ? hist.find((h) => h.member === r.member && Math.abs(h.at - a) < 10000 && / is blocked: /.test(String(h.text))) : null;
        add("you", r.member, a, z, line ? String(line.text).replace(/^.*? is blocked: /, "") : "Waited in its terminal for a question or a permission");
      }
      for (const [a, z, e] of sp.limit) add("limit", r.member, a, z, `at the ${e.program ?? r.program ?? "program"} usage limit${e.until ? ` (reset ${e.until})` : ""}`);
      for (const [a, z] of sp.stall) add("stall", r.member, a, z, hist.find((h) => h.member === r.member && Math.abs(h.at - a) < 10000 && isStall(String(h.text)))?.text?.replace(/ Peek at .*$/, "") ?? "Stalled");
      for (const [a, z] of sp.slot) add("slot", r.member, a, z, "Waited for a browser slot");
      continue;
    }
    for (const [a, z] of waitsOf(r, hist)) {
      const line = hist.find((h) => h.at === a && h.member === r.member);
      add("you", r.member, a, z ?? r.ended ?? now, String(line?.text ?? "").replace(/^.*? is blocked: /, ""));
    }
    for (const [a, z] of limitsOf(r)) add("limit", r.member, a, z ?? r.ended ?? now, `at the ${r.program ?? "program"} usage limit`);
  }
  // Compactions the engine read from the transcripts.
  for (const r of runs) for (const c of r.context?.compactions ?? []) {
    if (!c.at) continue;
    add("compact", r.member, c.at, c.at + (c.ms ?? 0), `Context compacted${c.preTokens ? ` at ${Math.round(c.preTokens / 1000)}k tokens` : ""}${c.trigger ? ` (${c.trigger})` : ""}`);
  }
  // Waits the engine recorded: exact, with their reason.
  const waits = t.waits ?? [];
  for (const w of waits) add(WAIT_KINDS[w.why] ?? "idle", t.assignee, w.from, w.to ?? now, w.text || "Waited in In progress with no reason recorded");
  const recordedFrom = waits.length ? waits[0].from : Infinity;
  // Between runs: why the next one started late (before the engine recorded waits).
  for (let i = 1; i < runs.length; i++) {
    if (runs[i].started < from) continue;
    const before = runs.slice(0, i);
    const start = Math.max(...before.map((r) => r.ended ?? r.started));
    const end = runs[i].started;
    if (end - start < minMs || start >= recordedFrom - 2000) continue;
    const line = hist.find((h) => h.at >= start - 2000 && h.at <= end + 2000 && gapKind(h.text));
    const last = before.reduce((a, b) => ((b.ended ?? b.started) > (a.ended ?? a.started) ? b : a));
    if (line) add(gapKind(line.text).kind, runs[i].member, start, end, line.text);
    else if (last.result?.action === "handoff") add("idle", runs[i].member, start, end, "Handed on; the next run started late with no reason recorded");
  }
  // Waiting now: In progress, no run, the reason the card shows.
  const going = runs.some((r) => !r.ended && !r.result);
  if (!going && t.column === "doing" && runs.length && !waits.length) {
    const start = Math.max(...runs.map((r) => r.ended ?? r.started));
    const why = t.wait ?? hist.filter((h) => h.at >= start - 2000 && gapKind(h.text)).at(-1)?.text ?? null;
    add(why && gapKind(why) ? gapKind(why).kind : "idle", t.assignee, start, now, why ?? "Waits in In progress with no reason recorded");
  }
  // From the history: stalls (until the run ends), failed runs, setup problems.
  const late = runs.filter((r) => runReaches(r, from));
  for (const h of hist) {
    // An older line counts only as a stall whose run ended inside the window.
    if (h.at < from && !late.some((r) => r.member === h.member && r.started <= h.at)) continue;
    const text = String(h.text ?? "");
    if (isStall(text)) {
      const r = inRun(h.at, h.member);
      if (r?.events?.length) continue; // its events have it
      add("stall", h.member, h.at, r ? r.ended ?? now : h.at, text.replace(/ Peek at .*$/, ""));
    } else if (isFailed(text)) add("failed", h.member, h.at, h.at, text);
    else if (text.startsWith("Secret ") && SETUP.test(text)) add("setup", h.member, h.at, h.at, text.replace(/ \(Unable.*$/, ""));
  }
  return out.sort((a, b) => b.start - a.start);
}

// Per kind: { kind, count, ms } in KINDS order, only kinds that happened.
export function totals(list) {
  return Object.keys(KINDS).map((kind) => {
    const of = list.filter((x) => x.kind === kind);
    return { kind, count: of.length, ms: of.reduce((n, x) => n + x.ms, 0) };
  }).filter((x) => x.count > 0);
}
