// node --test mods/board/engine/engine.flow.test.mjs
//
// The engine end to end, one pass at a time (--once), on a scratch board home
// with a fake herdr-core: requests go into inbox/, and the test reads
// tasks.json and the fake core's terminals. Never a real board or core.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ENGINE = path.join(path.dirname(fileURLToPath(import.meta.url)), "engine.mjs");

// A fake `hc`: `connect` answers hello, terminal.list and doc.get (one space on
// the board's folder); `run` adds a live terminal; `kill` ends one.
const FAKE_HC = `
import fs from "node:fs";
const F = process.env.FAKE_HC_STATE;
const read = () => JSON.parse(fs.readFileSync(F, "utf8"));
const write = (s) => { fs.writeFileSync(F + ".tmp", JSON.stringify(s)); fs.renameSync(F + ".tmp", F); };
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "connect") {
  let buf = "";
  process.stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      const s = read();
      const result = m.method === "terminal.list" ? { terminals: s.terminals }
        : m.method === "doc.get" ? { value: { spaces: [{ id: "s1", name: "scratch", folder: s.folder, tabs: [{ id: "tb1", root: { content: { terminal: "t0" } } }] }] } }
        : m.method === "terminal.read" ? { text: (s.screens ?? {})[m.params.terminal] ?? "" }
        : {};
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
    }
  });
} else if (cmd === "run") {
  const s = read();
  const labels = {};
  let cwd = null;
  for (let i = 0; i < rest.length && rest[i] !== "--"; i++) {
    if (rest[i] === "--label") { const [k, ...v] = rest[++i].split("="); labels[k] = v.join("="); }
    if (rest[i] === "--cwd") cwd = rest[++i];
  }
  const address = "t" + (s.terminals.length + 1);
  s.terminals.push({ address, state: "live", status: "working", labels, cwd });
  write(s);
  process.stdout.write(JSON.stringify({ address }) + "\\n");
} else if (cmd === "send") {
  const s = read();
  let only = null;
  const args = [];
  for (let i = 0; i < rest.length; i++) { if (rest[i] === "--if") only = rest[++i]; else if (!rest[i].startsWith("--")) args.push(rest[i]); }
  const [address, text] = args;
  const k = s.terminals.find((x) => x.address === address);
  if (!k || k.state !== "live" || k.status === "blocked" || (only && k.status !== only)) { process.stderr.write("not sent\\n"); process.exit(1); }
  (s.sent ??= []).push({ address, text, only });
  write(s);
  process.stdout.write("{}\\n");
} else if (cmd === "kill") {
  const s = read();
  for (const k of s.terminals) if (k.address === rest[0]) k.state = "exited";
  write(s);
} else process.stdout.write("{}\\n");
`;

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "board-flow-"));
  const home = path.join(root, "home");
  const folder = path.join(root, "repo");
  fs.mkdirSync(home); fs.mkdirSync(folder);
  fs.writeFileSync(path.join(root, "fake-hc.mjs"), FAKE_HC);
  const hc = path.join(root, "hc");
  fs.writeFileSync(hc, `#!/bin/sh\nexec "${process.execPath}" "${path.join(root, "fake-hc.mjs")}" "$@"\n`, { mode: 0o755 });
  const state = path.join(root, "core.json");
  fs.writeFileSync(state, JSON.stringify({ folder, terminals: [{ address: "t0", state: "live", status: null, labels: {}, cwd: folder }] }));
  const member = (id, name, role, capacity, handoffs) => ({ id, name, role, program: "fake", model: "", color: "ansi1", capacity, handoffs, secrets: [], args: [], brief: `## ${role}\n\nYou ${role}.` });
  fs.writeFileSync(path.join(home, "teams.json"), JSON.stringify([{ id: "tm1", name: "Default", members: [
    member("planner", "Ana", "Planner", 3, ["builder"]),
    member("builder", "Bo", "Builder", 1, ["reviewer"]),
    member("reviewer", "Cy", "Reviewer", 1, ["builder"]),
  ] }]));
  // "fake" runs `true`: the engine only checks that it is installed.
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ autopilot: true, niceness: 0, gatePressure: 0, gateLoad: 0, programs: { fake: { name: "Fake", run: ["true"] } }, runLimitV2: true }));
  // A fake gh: `pr view <url> --json state` answers from gh.json; anything else fails (as with no GitHub).
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "gh.json"), "{}");
  fs.writeFileSync(path.join(root, "bin", "gh"), `#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = view ]; then s=$("${process.execPath}" -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=m[process.argv[2]];if(!v)process.exit(1);console.log(JSON.stringify({state:v}))' "${path.join(root, "gh.json")}" "$3") || exit 1; echo "$s"; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  let n = 0;
  const env = { ...process.env, FAKE_HC_STATE: state, PATH: `${path.join(root, "bin")}:${process.env.PATH}` };
  const pass = () => execFileSync(process.execPath, [ENGINE, "--home", home, "--hc", hc, "--once"], { env, stdio: "pipe", timeout: 60000 });
  const core = () => JSON.parse(fs.readFileSync(state, "utf8"));
  const setStatus = (address, status) => { const s = core(); s.terminals.find((k) => k.address === address).status = status; fs.writeFileSync(state, JSON.stringify(s)); };
  const tasks = () => JSON.parse(fs.readFileSync(path.join(home, "tasks.json"), "utf8"));
  const task = (id) => tasks().find((t) => t.id === id);
  // One request, one pass; returns the engine's answer.
  const ask = (req) => {
    const name = `r${++n}.json`;
    fs.mkdirSync(path.join(home, "inbox"), { recursive: true });
    fs.writeFileSync(path.join(home, "inbox", `.${name}`), JSON.stringify({ from: "the test", ...req }));
    fs.renameSync(path.join(home, "inbox", `.${name}`), path.join(home, "inbox", name));
    pass();
    for (const box of ["done", "failed"]) {
      try { return { box, ...JSON.parse(fs.readFileSync(path.join(home, "inbox", box, name), "utf8")) }; } catch {}
    }
    return null;
  };
  const result = (t, r, res) => fs.writeFileSync(path.join(home, "tasks", t.id, `result.${r.id}.json`), JSON.stringify(res));
  // A kill is sent without waiting: give the fake core a moment.
  const killed = async (address) => {
    for (let i = 0; i < 50; i++) { if (core().terminals.find((k) => k.address === address)?.state === "exited") return true; await new Promise((r) => setTimeout(r, 100)); }
    return false;
  };
  return { root, home, folder, pass, ask, task, tasks, core, setStatus, result, killed, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// A task in doing for Bo, whose run is blocked on a question to the person.
function blockedForBo(s, title = "Decide the threshold") {
  const made = s.ask({ title, folder: s.folder, assignee: "Bo", column: "doing" });
  assert.equal(made.started, true, JSON.stringify(made));
  const t = s.task(made.id);
  const r = t.runs.at(-1);
  s.result(t, r, { action: "blocked", summary: "I can only hand off to Cy: route it to Ana." });
  // After its question, Claude stops and waits: the core says "done".
  s.setStatus(r.terminal, "done");
  s.pass();
  assert.match(s.task(t.id).attention, /^Bo needs you/);
  return { id: t.id, run: r };
}

test("assign ends the previous member's blocked run, frees the slot and starts the new assignee", async () => {
  const s = scratch();
  try {
    const { id, run } = blockedForBo(s);
    const ans = s.ask({ op: "assign", id, assignee: "Ana" });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    assert.equal(ans.ended, "Bo");
    assert.equal(ans.started, true);
    const t = s.task(id);
    const old = t.runs.find((x) => x.id === run.id);
    assert.ok(old.ended);
    assert.equal(old.exit, "reassigned");
    assert.equal(t.attention, null);
    const now = t.runs.at(-1);
    assert.equal(now.member, "planner");
    assert.ok(!now.ended);
    assert.ok(await s.killed(run.terminal), "Bo's session was not ended");
  } finally { s.cleanup(); }
});

test("a run waiting for the person's answer frees its member's slot", () => {
  const s = scratch();
  try {
    blockedForBo(s);
    // Bo has capacity 1 and one blocked run: a hand-off to him starts at once.
    const other = s.ask({ title: "Second task", folder: s.folder, assignee: "Ana", column: "doing" });
    const ot = s.task(other.id);
    s.result(ot, ot.runs.at(-1), { action: "handoff", to: "Bo", summary: "Plan ready." });
    s.pass();
    const second = s.task(other.id);
    assert.equal(second.queued, false);
    assert.equal(second.runs.at(-1).member, "builder");
    assert.ok(!second.runs.at(-1).ended);
  } finally { s.cleanup(); }
});

test("a working run goes on after a reassign or a move to To do, and the answer says so", async () => {
  const s = scratch();
  try {
    const made = s.ask({ title: "Busy work", folder: s.folder, assignee: "Bo", column: "doing" });
    const r = s.task(made.id).runs.at(-1);
    const ans = s.ask({ op: "assign", id: made.id, assignee: "Ana" });
    assert.equal(ans.started, false);
    assert.match(ans.warning, /^Bo is still on it \(working\)/);
    const moved = s.ask({ op: "move", id: made.id, column: "todo" });
    assert.match(moved.warning, /^Bo is still on it \(working\)/);
    const t = s.task(made.id);
    assert.equal(t.runs.length, 1);
    assert.ok(!t.runs[0].ended);
    assert.equal(s.core().terminals.find((k) => k.address === r.terminal).state, "live");
  } finally { s.cleanup(); }
});

test("the brief lets every member hand back to the Planner for a decision", () => {
  const s = scratch();
  try {
    const made = s.ask({ title: "Build it", folder: s.folder, assignee: "Bo", column: "doing" });
    const brief = fs.readFileSync(path.join(s.home, "tasks", made.id, "brief.md"), "utf8");
    assert.match(brief, /You may hand off to: Cy \(Reviewer\), Ana \(Planner\)\./);
    assert.match(brief, /needs a decision about its plan .* hand off to Ana \(Planner\)/);
  } finally { s.cleanup(); }
});

test("a move to To do ends the run and its note; back in doing the assignee starts again", async () => {
  const s = scratch();
  try {
    const { id, run } = blockedForBo(s);
    const away = s.ask({ op: "move", id, column: "todo" });
    assert.equal(away.ended, "Bo");
    let t = s.task(id);
    assert.equal(t.runs.find((x) => x.id === run.id).exit, "moved to To do");
    assert.equal(t.attention, null);
    assert.ok(await s.killed(run.terminal));
    const back = s.ask({ op: "move", id, column: "doing" });
    assert.equal(back.started, true, JSON.stringify(back));
    t = s.task(id);
    assert.equal(t.runs.length, 2);
    assert.ok(!t.runs.at(-1).ended);
  } finally { s.cleanup(); }
});

test("a move to doing while the assignee's own run is still on it says so", () => {
  const s = scratch();
  try {
    const { id } = blockedForBo(s);
    const ans = s.ask({ op: "move", id, column: "doing" });
    assert.equal(ans.started, false);
    assert.match(ans.warning, /^Bo is still on it \(/);
  } finally { s.cleanup(); }
});

test("an update from the screen that changes the assignee hands a doing task over", async () => {
  const s = scratch();
  try {
    const { id, run } = blockedForBo(s);
    const ans = s.ask({ op: "update", id, patch: { assignee: "Ana" } });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    const t = s.task(id);
    assert.equal(t.runs.find((x) => x.id === run.id).exit, "reassigned");
    assert.equal(t.runs.at(-1).member, "planner");
    assert.ok(!t.runs.at(-1).ended);
    assert.ok(await s.killed(run.terminal));
  } finally { s.cleanup(); }
});

test("a stop right after a reply does not restart the member, and a move to Backlog leaves no note", async () => {
  const s = scratch();
  try {
    const { id, run } = blockedForBo(s);
    s.ask({ op: "reply", id, text: "Park it." }); // clears the note
    const stop = s.ask({ op: "stop", id, how: "parked until the PR merges" });
    assert.equal(stop.box, "done");
    assert.ok(await s.killed(run.terminal), "a stop with a reason of its own must end the session too");
    s.pass();
    s.pass();
    let t = s.task(id);
    assert.equal(t.runs.length, 1, "the engine restarted the stopped member");
    assert.equal(t.queued, false);
    assert.equal(t.runs[0].exit, "parked until the PR merges");
    // A note left from the stopped run goes with a move to Backlog.
    s.ask({ op: "update", id, patch: { attention: "Bo needs you: old question" } });
    s.ask({ op: "move", id, column: "backlog" });
    t = s.task(id);
    assert.equal(t.attention, null);
    assert.equal(t.runs.length, 1);
    // A stopped run takes no replies.
    const reply = s.ask({ op: "reply", id, text: "Anything?" });
    assert.equal(reply.box, "failed");
  } finally { s.cleanup(); }
});

// A member whose first program is at its usage limit goes on with its fallback:
// a run in the middle of its work moves (with a handover), and new starts take
// the fallback until the reset. A member without a fallback waits.
test("a usage limit moves a run to the member's fallback program", async () => {
  process.env.BOARD_SWITCH_CONFIRM_MS = "0";
  const s = scratch();
  try {
    const teams = JSON.parse(fs.readFileSync(path.join(s.home, "teams.json"), "utf8"));
    const bo = teams[0].members.find((m) => m.id === "builder");
    Object.assign(bo, { program: "codex", model: "gpt-x", args: [], fallbacks: [{ program: "fake", model: "", args: ["--fallback-arg"] }] });
    const cy = teams[0].members.find((m) => m.id === "reviewer");
    Object.assign(cy, { program: "codex", fallbacks: [] });
    fs.writeFileSync(path.join(s.home, "teams.json"), JSON.stringify(teams));
    const st = JSON.parse(fs.readFileSync(path.join(s.home, "settings.json"), "utf8"));
    st.programs.codex = { name: "Codex", run: ["true"] };
    fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify(st));

    const made = s.ask({ title: "Build the parser", folder: s.folder, assignee: "Bo", column: "doing" });
    assert.equal(made.started, true, JSON.stringify(made));
    const r1 = s.task(made.id).runs.at(-1);
    assert.equal(r1.program, "codex");

    // Codex goes back to its prompt; its limit line shows a moment later.
    s.setStatus(r1.terminal, "idle");
    s.pass(); // reads a screen without the limit yet
    assert.equal(s.task(made.id).runs.at(-1).limit ?? null, null);
    const c = s.core();
    c.screens = { [r1.terminal]: "• Wrote the tokenizer.\n■ You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage or try again at 11:55 PM.\n› Ask Codex" };
    fs.writeFileSync(path.join(s.root, "core.json"), JSON.stringify(c));
    await new Promise((r) => setTimeout(r, 5200));
    s.pass(); // reads again, sees the limit and (confirmed at once here) moves the run
    assert.equal(s.task(made.id).runs.find((r) => r.id === r1.id).limit?.until, "11:55 PM");
    s.pass(); // a quiet pass: nothing moves twice
    const t = s.task(made.id);
    const old = t.runs.find((r) => r.id === r1.id);
    assert.equal(old.exit, "limit-switch");
    assert.equal(await s.killed(r1.terminal), true);
    const r2 = t.runs.at(-1);
    assert.notEqual(r2.id, r1.id);
    assert.equal(t.runs.length, 2);
    assert.equal(r2.program, "fake");
    assert.equal(r2.takesOver, r1.id);
    assert.match(t.history.map((h) => h.text).join("\n"), /Bo hit the Codex usage limit \(reset 11:55 PM\) and goes on with Fake/);
    const brief = fs.readFileSync(path.join(s.home, "tasks", made.id, "brief.md"), "utf8");
    assert.match(brief, /# You take over from Codex/);
    const handover = fs.readFileSync(path.join(s.home, "tasks", made.id, `handover.${r1.id}.md`), "utf8");
    assert.match(handover, /Wrote the tokenizer/);
    assert.equal(t.attention ?? null, null);
    const state = JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8"));
    assert.ok(state.limitGates.codex, "the Codex gate is set");

    // A new start of Bo takes the fallback while Codex is at its limit.
    const second = s.ask({ title: "Build the lexer", folder: s.folder, assignee: "Bo", column: "doing" });
    assert.equal(second.started, true, JSON.stringify(second));
    const t2 = s.task(second.id);
    assert.equal(t2.runs.at(-1).program, "fake");
    assert.match(t2.history.at(-1).text, /Bo \(Builder\) started on Fake: Codex is at its usage limit until 11:55 PM/);

    // Cy has no fallback: Bo's hand-off to Cy waits for the reset.
    s.result(t, r2, { action: "handoff", to: "Cy", summary: "Built it." });
    s.pass();
    const after = s.task(made.id);
    assert.equal(after.assignee, "reviewer");
    assert.equal(after.queued, true);
    assert.match(after.wait, /^Waits for the usage limit to reset at 11:55 PM/);
    assert.equal(after.runs.at(-1).id, r2.id);
  } finally {
    delete process.env.BOARD_SWITCH_CONFIRM_MS;
    s.cleanup();
  }
});

// ---- the watchdog ----

// A board whose team has a Watchdog (Wes, on "claude", which runs `true` here)
// and no wait before a stop is sent to it.
function watched() {
  const s = scratch();
  const teams = JSON.parse(fs.readFileSync(path.join(s.home, "teams.json"), "utf8"));
  teams[0].members.push({ id: "watch", name: "Wes", role: "Watchdog", program: "claude", model: "", color: "ansi3", capacity: 1, handoffs: [], secrets: [], args: [], brief: "## Watchdog\n\nYou unblock tasks." });
  fs.writeFileSync(path.join(s.home, "teams.json"), JSON.stringify(teams));
  const settings = JSON.parse(fs.readFileSync(path.join(s.home, "settings.json"), "utf8"));
  settings.programs.claude = { name: "Claude Code", run: ["true"] };
  settings.watchDelay = 0;
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify(settings));
  // Each board turns its watchdog on (off by default).
  s.ask({ op: "board-set", folder: s.folder, settings: { watchdog: true } });
  return s;
}
const sessionOf = (s) => s.core().terminals.filter((k) => k.labels["board.watch"]);
const sent = (s) => s.core().sent ?? [];

test("a board whose team has a Watchdog gets one session, in the background, with its brief", () => {
  const s = watched();
  try {
    s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass(); s.pass();
    const live = sessionOf(s).filter((k) => k.state === "live");
    assert.equal(live.length, 1);
    assert.equal(live[0].labels["herdr.space"], undefined, "it has no Herdr tab");
    assert.equal(live[0].labels["herdr.tab"], undefined);
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0];
    const brief = fs.readFileSync(path.join(s.home, "watchdog", board.id, "brief.md"), "utf8");
    assert.match(brief, /\[board event\]/);
    assert.match(brief, /Only messages without that mark come from the person/);
    assert.ok(fs.existsSync(path.join(s.home, "watchdog", "bin", "hc")));
  } finally { s.cleanup(); }
});

test("a stop goes to the session as a marked board event, and only while the session is idle", () => {
  const s = watched();
  try {
    s.ask({ title: "Warm up", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const wt = sessionOf(s)[0].address;
    s.setStatus(wt, "working");
    const { id } = blockedForBo(s);
    s.pass(); s.pass();
    assert.equal(sent(s).length, 0, "it typed while the session worked");
    s.setStatus(wt, "blocked");
    s.pass();
    assert.equal(sent(s).length, 0, "it typed into the session's question");
    const ev = JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).events.filter((e) => e.title === "Wes needs you");
    assert.equal(ev.length, 1);
    assert.equal(ev[0].terminal, wt);
    assert.equal(ev[0].sound, "blocked");
    s.pass();
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).events.filter((e) => e.title === "Wes needs you").length, 1, "it rang twice");
    s.setStatus(wt, "idle");
    s.pass();
    assert.equal(sent(s).length, 1);
    const m = sent(s)[0];
    assert.equal(m.address, wt);
    assert.equal(m.only, "idle");
    assert.match(m.text, /^\[board event\]/);
    assert.match(m.text, new RegExp(`task ${id}`));
    assert.match(m.text, /\n   > Bo needs you: I can only hand off to Cy/);
    s.pass();
    assert.equal(sent(s).length, 1, "the same stop went twice");
  } finally { s.cleanup(); }
});

test("what piles up goes as one message, and a stop that ended before is dropped", () => {
  const s = watched();
  try {
    s.ask({ title: "Warm up", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const wt = sessionOf(s)[0].address;
    s.setStatus(wt, "working");
    const a = blockedForBo(s, "First stop");
    const ans = s.ask({ op: "assign", id: a.id, assignee: "Ana" }); // the person answers it first
    assert.equal(ans.box, "done");
    const made = s.ask({ title: "Ship it", folder: s.folder, assignee: "Bo", column: "review" });
    const tj = JSON.parse(fs.readFileSync(path.join(s.home, "tasks.json"), "utf8"));
    const t = tj.find((x) => x.id === made.id);
    t.prs = [{ number: 42, url: "u", state: "OPEN", draft: false, review: "APPROVED", merge: "CLEAN", reviews: 1, reviewedAt: null }];
    t.worktree = { path: s.folder, branch: "board/ship-it", base: "main", repo: s.folder };
    fs.writeFileSync(path.join(s.home, "tasks.json"), JSON.stringify(tj));
    s.pass(); s.pass();
    s.setStatus(wt, "idle");
    s.pass();
    assert.equal(sent(s).length, 1);
    assert.match(sent(s)[0].text, /Ship it/);
    assert.match(sent(s)[0].text, /#42 u: OPEN, review APPROVED, merge state CLEAN/);
    assert.doesNotMatch(sent(s)[0].text, /First stop/);
  } finally { s.cleanup(); }
});

test("the board's switch ends the session; closing its tab stops it until Start", () => {
  const s = watched();
  try {
    s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const first = sessionOf(s)[0].address;
    s.ask({ op: "board-set", folder: s.folder, settings: { watchdog: false } });
    s.pass();
    assert.ok(sessionOf(s).every((k) => k.state !== "live"));
    s.ask({ op: "board-set", folder: s.folder, settings: { watchdog: true } });
    s.pass();
    const second = sessionOf(s).find((k) => k.state === "live");
    assert.ok(second && second.address !== first);
    // The person closes its tab: the terminal is gone, and it stays stopped.
    const c = s.core(); c.terminals = c.terminals.filter((k) => k.address !== second.address); fs.writeFileSync(path.join(s.root, "core.json"), JSON.stringify(c));
    const st = JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8"));
    const board = Object.keys(st.watchers)[0];
    st.watchers[board].started -= 60000; fs.writeFileSync(path.join(s.home, "state.json"), JSON.stringify(st));
    s.pass(); s.pass();
    assert.equal(sessionOf(s).filter((k) => k.state === "live").length, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).watchers[board].stopped.why, "ended");
    const ans = s.ask({ op: "watch-session", board, action: "start" });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    s.pass();
    assert.equal(sessionOf(s).filter((k) => k.state === "live").length, 1);
  } finally { s.cleanup(); }
});

test("watch-waiting puts what a task waits for on its card, and a new event clears it", () => {
  const s = watched();
  try {
    const { id } = blockedForBo(s);
    const ans = s.ask({ op: "watch-waiting", id, text: "a reviewer's review of #42" });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    assert.equal(s.task(id).watch.waiting.text, "a reviewer's review of #42");
    s.ask({ op: "assign", id, assignee: "Ana" }); // the stop is over
    s.pass();
    assert.equal(s.task(id).watch.waiting, null);
  } finally { s.cleanup(); }
});

test("leftovers of the headless watchdog are cleaned up once", () => {
  const s = watched();
  try {
    const made = s.ask({ title: "Old", folder: s.folder, assignee: "Bo", column: "review" });
    const tj = JSON.parse(fs.readFileSync(path.join(s.home, "tasks.json"), "utf8"));
    Object.assign(tj.find((x) => x.id === made.id), { attention: "Wes (Watchdog) asks you: Merge?", watch: { ask: { text: "x" }, runs: [{}], decisions: 2, waiting: { text: "w", key: null, at: 1 } } });
    fs.writeFileSync(path.join(s.home, "tasks.json"), JSON.stringify(tj));
    s.pass();
    const t = s.task(made.id);
    assert.equal(t.attention, null);
    assert.equal(t.watch.ask, undefined);
    assert.equal(t.watch.runs, undefined);
    assert.equal(t.watch.decisions, undefined);
  } finally { s.cleanup(); }
});

test("nobody can assign the watchdog a task, and without one there is no session", () => {
  const s = watched();
  try {
    const made = s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    const ans = s.ask({ op: "assign", id: made.id, assignee: "Wes" });
    assert.equal(ans.box, "failed");
    assert.match(ans.error, /Watchdog and does not work on tasks/);
  } finally { s.cleanup(); }
  const s2 = scratch();
  try {
    blockedForBo(s2);
    s2.pass(); s2.pass();
    assert.equal(sessionOf(s2).length, 0);
  } finally { s2.cleanup(); }
});

test("a session whose last turn nobody read yet (done) counts as idle", () => {
  const s = watched();
  try {
    s.ask({ title: "Warm up", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const wt = sessionOf(s)[0].address;
    s.setStatus(wt, "done");
    blockedForBo(s, "A stop");
    s.pass(); s.pass();
    assert.equal(sent(s).length, 1);
    assert.equal(sent(s)[0].only, null);
    assert.match(sent(s)[0].text, /A stop/);
  } finally { s.cleanup(); }
});

test("removing the board ends its watchdog session and removes its record and folder", () => {
  const s = watched();
  try {
    const made = s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const wt = sessionOf(s).find((k) => k.state === "live");
    assert.ok(wt);
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    assert.ok(fs.existsSync(path.join(s.home, "watchdog", board, "brief.md")));
    const ans = s.ask({ op: "board-remove", board, tasks: true });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    assert.equal(s.task(made.id), undefined);
    for (let i = 0; i < 30 && s.core().terminals.find((k) => k.address === wt.address).state === "live"; i++) execFileSync("sleep", ["0.1"]);
    assert.equal(s.core().terminals.find((k) => k.address === wt.address).state, "exited");
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).watchers[board], undefined);
    assert.ok(!fs.existsSync(path.join(s.home, "watchdog", board)));
  } finally { s.cleanup(); }
});

test("removing a board moves its task folders aside at once and deletes them in the background", () => {
  const s = watched();
  try {
    const made = s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const dir = path.join(s.home, "tasks", made.id);
    fs.mkdirSync(path.join(dir, "builds"), { recursive: true });
    fs.writeFileSync(path.join(dir, "builds", "a.txt"), "x");
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    assert.equal(s.ask({ op: "board-remove", board, tasks: true }).box, "done");
    assert.ok(!fs.existsSync(dir));
    const trash = path.join(s.home, "trash");
    for (let i = 0; i < 50 && fs.readdirSync(trash).length; i++) execFileSync("sleep", ["0.1"]);
    assert.deepEqual(fs.readdirSync(trash), []);
  } finally { s.cleanup(); }
});

test("toggling the watchdog off and on leaves exactly one session, and a stray watchdog terminal ends", async () => {
  const s = watched();
  try {
    s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    for (let i = 0; i < 3; i++) {
      s.ask({ op: "board-set", folder: s.folder, settings: { watchdog: false } });
      s.pass();
      s.ask({ op: "board-set", folder: s.folder, settings: { watchdog: true } });
      s.pass();
    }
    for (const k of sessionOf(s).slice(0, -1)) assert.ok(await s.killed(k.address), `old session ${k.address} still runs`);
    assert.equal(sessionOf(s).filter((k) => k.state === "live").length, 1);
    // A watchdog terminal the board does not know (a kill that never happened).
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    const c = s.core(); c.terminals.push({ address: "t99", state: "live", status: "idle", labels: { "board.watch": board }, cwd: s.folder }); fs.writeFileSync(path.join(s.root, "core.json"), JSON.stringify(c));
    s.pass();
    assert.ok(await s.killed("t99"), "the stray session still runs");
    assert.equal(sessionOf(s).filter((k) => k.state === "live").length, 1);
  } finally { s.cleanup(); }
});

test("the session's brief says how this board works, with its real settings", () => {
  const s = watched();
  try {
    s.ask({ op: "board-set", folder: s.folder, settings: { pickup: true } });
    s.ask({ title: "Something", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    // A restart writes the brief again, with the board's settings now.
    s.ask({ op: "watch-session", board, action: "restart" });
    s.pass();
    const brief = fs.readFileSync(path.join(s.home, "watchdog", board, "brief.md"), "utf8");
    assert.match(brief, /# How this board works/);
    assert.match(brief, /pick-up on/);
    assert.match(brief, /a task moved to To do starts again within seconds/);
    assert.match(brief, /park it in Backlog, never in To do or In progress/);
  } finally { s.cleanup(); }
});

test("a parked task waits for a pull request: when it merges, the session hears it once", () => {
  const s = watched();
  try {
    s.ask({ title: "Warm up", folder: s.folder, assignee: "Bo", column: "todo" });
    s.pass();
    const wt = sessionOf(s)[0].address;
    s.setStatus(wt, "idle");
    const made = s.ask({ title: "Type-check apart", folder: s.folder, assignee: "Bo", column: "backlog" });
    const url = "https://github.com/acme/app/pull/7461";
    const bad = s.ask({ op: "watch-waiting", id: made.id, text: "#7461", pr: "not a url" });
    assert.equal(bad.box, "failed");
    const ans = s.ask({ op: "watch-waiting", id: made.id, text: "#7461 to merge into feature/identity-app", pr: url });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    s.pass();
    assert.equal(s.task(made.id).watch.waiting.pr, url, "the wait must stay while nothing happens");
    assert.equal(sent(s).length, 0);
    fs.writeFileSync(path.join(s.root, "gh.json"), JSON.stringify({ [url]: "MERGED" }));
    // The engine checks a wait every few minutes; a new engine process checks at once.
    s.pass(); s.pass();
    const t = s.task(made.id);
    assert.equal(t.watch.waiting, null);
    assert.equal(sent(s).length, 1);
    assert.match(sent(s)[0].text, /Type-check apart/);
    assert.match(sent(s)[0].text, /It waited for: #7461 to merge into feature\/identity-app\. https:\/\/github.com\/acme\/app\/pull\/7461 is now MERGED/);
    s.pass();
    assert.equal(sent(s).length, 1, "it heard it twice");
  } finally { s.cleanup(); }
});

test("watch-ask and the core's turn count: the asking turn ending is no answer; the next turn is, even a fast one", () => {
  const s = watched();
  try {
    const made = s.ask({ title: "Task A", folder: s.folder, assignee: "Bo", column: "backlog" });
    s.pass();
    const wt = sessionOf(s)[0].address;
    const setTurn = (n) => { const c = s.core(); c.terminals.find((k) => k.address === wt).turn = n; fs.writeFileSync(path.join(s.root, "core.json"), JSON.stringify(c)); };
    const asking = () => JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).watchers[board].asking;
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    // It asks during turn 87; that turn ends and the count moves to 88: still waiting for the person.
    s.setStatus(wt, "working"); setTurn(87);
    s.ask({ op: "watch-ask", board, id: made.id, question: "Push when green?" });
    assert.equal(asking().turn, 87);
    setTurn(88); s.setStatus(wt, "done"); s.pass(); s.pass();
    assert.ok(asking(), "the asking turn's own end cleared the question");
    assert.equal(asking().idleTurn, 88);
    assert.match(s.task(made.id).attention, /Push when green/);
    // The person answers; that turn ends before any pass saw it working.
    setTurn(89); s.pass();
    assert.equal(asking(), null);
    assert.equal(s.task(made.id).attention, null);
    // A fast answer: no pass saw it stop between asking (turn 90) and the answer turn's end (92).
    s.setStatus(wt, "working"); setTurn(90);
    s.ask({ op: "watch-ask", board, id: made.id, question: "Merge it?" });
    s.pass();
    assert.ok(asking());
    setTurn(92); s.setStatus(wt, "done"); s.pass();
    assert.equal(asking(), null);
  } finally { s.cleanup(); }
});

test("watch-ask: the question clears when its task goes on without the watchdog", () => {
  const s = watched();
  try {
    s.pass();
    const wt = sessionOf(s)[0].address;
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    const asking = () => JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).watchers[board].asking;
    // Bo asks; Wes passes it on to the person and waits.
    const { id, run } = blockedForBo(s);
    s.setStatus(wt, "working");
    s.ask({ op: "watch-ask", board, id, question: "Route it to Ana?" });
    assert.equal(asking().run, run.id);
    s.setStatus(wt, "done"); s.pass(); s.pass();
    assert.ok(asking(), "it cleared before anything happened");
    // The person answers Bo in his terminal instead: Bo works again.
    s.setStatus(run.terminal, "working"); s.pass();
    assert.equal(asking(), null);
    assert.doesNotMatch(s.task(id).attention ?? "", /Wes \(Watchdog\) asks you/);
    // Again, and this time someone else is assigned: a new run starts after the question.
    const b2 = blockedForBo(s, "Second task");
    s.ask({ op: "watch-ask", board, id: b2.id, question: "Who takes it?" });
    s.pass();
    assert.ok(asking());
    s.ask({ op: "assign", id: b2.id, assignee: "Ana" });
    s.pass();
    assert.equal(asking(), null);
  } finally { s.cleanup(); }
});

test("watch-ask: the board rings, marks the card, and clears it once the person answers in the session", () => {
  const s = watched();
  try {
    const made = s.ask({ title: "Task A", folder: s.folder, assignee: "Bo", column: "backlog" });
    s.pass();
    const wt = sessionOf(s)[0].address;
    s.setStatus(wt, "working");
    const board = JSON.parse(fs.readFileSync(path.join(s.home, "boards.json"), "utf8"))[0].id;
    const ans = s.ask({ op: "watch-ask", board, id: made.id, question: "Stop Bo's run on task A? I recommend yes." });
    assert.equal(ans.box, "done", JSON.stringify(ans));
    let st = JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8"));
    assert.equal(st.watchers[board].asking.question, "Stop Bo's run on task A? I recommend yes.");
    assert.ok(st.events.some((e) => e.title === "Wes needs you" && e.sound === "blocked"));
    assert.equal(s.task(made.id).attention, "Wes (Watchdog) asks you: Stop Bo's run on task A? I recommend yes.");
    s.setStatus(wt, "done"); s.pass();     // its turn ends: it waits
    assert.ok(JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8")).watchers[board].asking);
    assert.equal(sent(s).length, 0, "its own question went to it as a stop");
    blockedForBo(s, "Another stop");       // an event while it waits for the person: held
    s.pass(); s.pass();
    assert.equal(sent(s).length, 0, "an event went to it while it waited for the person");
    s.setStatus(wt, "working"); s.pass();  // the person answered in its session
    st = JSON.parse(fs.readFileSync(path.join(s.home, "state.json"), "utf8"));
    assert.equal(st.watchers[board].asking, null);
    assert.equal(s.task(made.id).attention, null);
    s.setStatus(wt, "idle"); s.pass();     // then the held event goes out
    assert.equal(sent(s).length, 1);
    assert.match(sent(s)[0].text, /Another stop/);
  } finally { s.cleanup(); }
});
