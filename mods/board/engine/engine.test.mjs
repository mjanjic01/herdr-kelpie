// node --test mods/board/engine/engine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { limitOf } from "./engine.mjs";

const LIMIT = [
  "⎿  You've hit your org's monthly spend limit · run /usage-credits to ask your admin for a higher limit · your session limit resets 10pm (Europe/Berlin)",
  "⏺ Usage limit reached · continuing automatically at 10pm · esc to cancel",
].join("\n");
const CANCELLED = `${LIMIT}\n⏺ Automatic continue cancelled · /rate-limit-options to re-arm`;
const STALE = [
  LIMIT,
  "⏺ Bash(npm test)",
  "  ⎿  Running…",
  "╭───────────────────────────────────────╮",
  "│ Bash command                          │",
  "│   npm test                            │",
  "│ Do you want to proceed?               │",
  "│ ❯ 1. Yes                              │",
  "╰───────────────────────────────────────╯",
].join("\n");

test("a limit in the message, continuing automatically", () => {
  assert.deepEqual(limitOf("blocked", "Usage limit reached · continuing automatically at 10pm · esc to cancel", null, ""), { until: "10pm", auto: true });
});

test("a limit on the screen, state error", () => {
  assert.deepEqual(limitOf("error", null, null, LIMIT), { until: "10pm", auto: true });
});

test("a cancelled automatic continue stops", () => {
  assert.deepEqual(limitOf("blocked", null, null, CANCELLED), { until: "10pm", auto: false });
});

test("a limit without auto-continue, time from resets", () => {
  assert.deepEqual(limitOf("blocked", null, null, "⎿  You've hit your limit · resets 3pm (Europe/Berlin)"), { until: "3pm", auto: false });
});

test("only blocked or error can be a limit", () => {
  assert.equal(limitOf("working", "Usage limit reached · continuing automatically at 10pm", null, ""), null);
});

test("a permission prompt is not a limit", () => {
  assert.equal(limitOf("blocked", "Do you want to proceed?", null, "Allow Bash(npm test)? (y/n)"), null);
});

test("only the last 15 lines count", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  lines[1] = "We talked about the usage limit reached earlier, and your limit resets tomorrow.";
  lines[39] = "Allow Bash(npm test)? (y/n)";
  assert.equal(limitOf("blocked", null, null, lines.join("\n")), null);
});

test("idle or no state is never a limit", () => {
  assert.equal(limitOf("idle", null, null, ""), null);
  assert.equal(limitOf(null, null, null, ""), null);
});

test("a cut message keeps auto, without a time", () => {
  assert.deepEqual(limitOf("blocked", "Usage limit reached · continuing automatica…", null, ""), { until: null, auto: true });
});

test("a cut message takes the time from the screen", () => {
  assert.deepEqual(limitOf("blocked", "Usage limit reached · continuing automatica…", null, LIMIT), { until: "10pm", auto: true });
});

test("a kind means the program asked something", () => {
  assert.equal(limitOf("blocked", "Usage limit reached · continuing automatically at 10pm", "permission", ""), null);
});

test("a limit line above later work is stale", () => {
  assert.equal(limitOf("blocked", null, null, STALE), null);
});

test("the message still wins over a stale screen", () => {
  assert.deepEqual(limitOf("blocked", "Usage limit reached · continuing automatically at 10pm", null, STALE), { until: "10pm", auto: true });
});

import { countedRuns, loopOf } from "./engine.mjs";
const off = (from, to) => ({ member: from, result: { action: "handoff", to } });

test("stopped runs do not count toward the run limit", () => {
  assert.equal(countedRuns({ runs: [{ member: "a", exit: "stopped" }, off("a", "b"), { member: "b" }] }), 1);
  assert.equal(countedRuns({ runBase: 1, runs: [off("a", "b"), off("b", "a"), { member: "a" }] }), 1);
  assert.equal(countedRuns({ runBase: 5, runs: [off("a", "b")] }), 0);
});

test("two grill rounds are not a loop", () => {
  assert.equal(loopOf({ runs: [off("ana", "greg"), off("greg", "ana"), off("ana", "greg"), off("greg", "ana"), off("ana", "bo"), off("bo", "cy")] }), null);
  assert.equal(loopOf({ runs: [off("ana", "greg"), off("greg", "ana"), off("ana", "greg"), off("greg", "ana")] }), null);
});

test("six hand-offs between the same two members are a loop", () => {
  const runs = [off("x", "y"), off("bo", "cy"), off("cy", "bo"), off("bo", "cy"), off("cy", "bo"), off("bo", "cy"), off("cy", "bo")];
  assert.deepEqual(loopOf({ runs }).sort(), ["bo", "cy"]);
  assert.equal(loopOf({ runs: runs.slice(0, -1) }), null);
});

test("a stopped run between hand-offs does not break or make a loop", () => {
  const runs = [off("bo", "cy"), off("cy", "bo"), { member: "bo", exit: "stopped" }, off("bo", "cy"), off("cy", "bo"), off("bo", "cy"), off("cy", "bo")];
  assert.deepEqual(loopOf({ runs }).sort(), ["bo", "cy"]);
});

import { decodePassword, securityLine } from "./engine.mjs";

test("Keychain values decode: quoted, hex and empty", () => {
  assert.equal(decodePassword('password: "plain-123"\n'), "plain-123");
  assert.equal(decodePassword('password: "a "q" \\ b"'), 'a "q" \\ b');
  assert.equal(decodePassword(`password: 0x${Buffer.from("ünï x").toString("hex").toUpperCase()}  "\\303\\274n\\303\\257 x"`), "ünï x");
  assert.equal(decodePassword("password: \n"), "");
  assert.equal(decodePassword("security: not found"), null);
});

import { keychainError } from "./engine.mjs";

test("a failed Keychain read names why: dark wake, locked, other; not found is missing", () => {
  assert.equal(keychainError(44, "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain."), null);
  assert.match(keychainError(24, ""), /dark wake/);
  assert.match(keychainError(36, "User interaction is not allowed."), /locked/);
  assert.match(keychainError(152, "Unable to obtain authorization for this operation."), /locked \(Unable to obtain authorization\)/);
  assert.equal(keychainError(51, "security: something broke\n"), "The Keychain refused the read (security exit 51: security: something broke).");
  assert.doesNotMatch(keychainError(9, 'password: "leak"\n'), /leak/);
});

test("a security -i line escapes quotes and backslashes", () => {
  assert.equal(securityLine("tm/m1/A", 'x"y\\z'), 'add-generic-password -U -s herdr-board -a "tm/m1/A" -w "x\\"y\\\\z"\n');
});

import { stranded, closable, busyBelow, psRows, resetAt } from "./engine.mjs";

test("a doing task with an assignee, no run, no note and not waiting is stranded", () => {
  assert.equal(stranded({ column: "doing", assignee: "cy", runs: [] }, null), true);
  assert.equal(stranded({ column: "doing", assignee: "cy", queued: true }, null), false);
  assert.equal(stranded({ column: "doing", assignee: "cy", attention: "x" }, null), false);
  assert.equal(stranded({ column: "todo", assignee: "cy" }, null), false);
  assert.equal(stranded({ column: "doing", assignee: "cy" }, { id: "r" }), false);
  assert.equal(stranded({ column: "doing", assignee: "cy", autopilot: false }, null), false);
});

test("idle sessions close after the task sat in Review or Done for a while", () => {
  const now = 10_000_000;
  const r = { id: "r1", result: { action: "done" }, idleAt: now - 16 * 60000 };
  const k = { state: "live", status: "idle", labels: {} };
  const done = { column: "done", doneAt: now - 31 * 60000, runs: [r] };
  assert.equal(closable(done, r, k, now), true);
  assert.equal(closable({ ...done, doneAt: now - 10 * 60000 }, r, k, now), false);
  assert.equal(closable({ column: "review", restAt: now - 31 * 60000, runs: [r] }, r, k, now), true);
  assert.equal(closable({ column: "review", restAt: now - 10 * 60000, runs: [r] }, r, k, now), false);
  assert.equal(closable({ column: "doing", runs: [r, { id: "r2" }] }, r, k, now), false);
  assert.equal(closable(done, r, k, now, 0), false);
  assert.equal(closable(done, { ...r, idleAt: now - 5 * 60000 }, k, now), false);
  assert.equal(closable(done, r, { ...k, status: "working" }, now), false);
  assert.equal(closable(done, r, { ...k, labels: { "herdr.tab": "tb1" } }, now), false);
});

test("handed-off and stopped sessions close after the closeHandoff idle time", () => {
  const now = 10_000_000;
  const k = { state: "live", status: "idle", labels: {} };
  const off = { id: "r1", result: { action: "handoff" }, idleAt: now - 4 * 60000 };
  const stopped = { id: "r2", ended: now - 5 * 60000, idleAt: now - 4 * 60000 };
  const doing = { column: "doing", runs: [off, stopped] };
  assert.equal(closable(doing, off, k, now), false);
  assert.equal(closable(doing, off, k, now, 30, 3), true);
  assert.equal(closable(doing, stopped, k, now, 30, 3), true);
  assert.equal(closable(doing, { ...off, idleAt: now - 2 * 60000 }, k, now, 30, 3), false);
  assert.equal(closable(doing, { ...off, idleAt: now - 16 * 60000 }, k, now, 30, 0), false);
  assert.equal(closable(doing, { ...off, idleAt: now - 16 * 60000 }, k, now), true);
  assert.equal(closable(doing, off, { ...k, labels: { "herdr.tab": "tb1" } }, now, 30, 3), false);
  // A finished run keeps its own rule.
  const done = { id: "r3", result: { action: "done" }, idleAt: now - 4 * 60000 };
  assert.equal(closable({ column: "done", doneAt: now - 31 * 60000, runs: [done] }, done, k, now, 30, 3), false);
});

test("a running Claude Bash command below the agent counts as busy", () => {
  const rows = psRows([
    "  100     1 /bin/zsh -lic x",
    "  200   100 claude --model x",
    "  300   200 node /path/to/mcp-server",
    "  400   200 /bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'npm test'",
    "  500   400 node vitest",
  ].join("\n"));
  assert.equal(busyBelow(200, rows), true);
  assert.equal(busyBelow(200, rows.filter((x) => x.pid !== 400 && x.pid !== 500)), false);
  assert.equal(busyBelow(null, rows), false);
});

test("a running Codex command or background terminal below the agent counts as busy", () => {
  const rows = psRows([
    "  200     1 codex --model gpt --sandbox workspace-write",
    "  210   200 npm exec chrome-devtools-mcp@latest --isolated",
    "  211   210 /bin/sh -c chrome-devtools-mcp",
    "  220   200 /opt/homebrew/Caskroom/codex/0.166.0/bin/codex-code-mode-host",
    "  230   200 /bin/zsh -c npx vitest related --run > out.log",
    "  231   230 npm exec vitest related",
  ].join("\n"));
  assert.equal(busyBelow(200, rows), true);
  assert.equal(busyBelow(200, rows.filter((x) => x.pid !== 230 && x.pid !== 231)), false); // MCP servers and the host only
});

test("a reset time is today, or tomorrow when it already passed", () => {
  const seen = new Date(2026, 9, 31, 19, 16).getTime();
  assert.equal(new Date(resetAt("10pm", seen)).getHours(), 22);
  assert.equal(new Date(resetAt("10pm", seen)).getDate(), 31);
  assert.equal(new Date(resetAt("1am", new Date(2026, 9, 31, 23, 0).getTime())).getDate(), 1);
  assert.equal(new Date(resetAt("10:30pm", seen)).getMinutes(), 30);
  assert.equal(resetAt("soon", seen), null);
});

import { chromesBelow } from "./engine.mjs";

test("chromesBelow finds the agent's Chrome main process only", () => {
  const C = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const rows = [
    { pid: 10, ppid: 1, command: "claude --model x" },
    { pid: 11, ppid: 10, command: "npm exec chrome-devtools-mcp@latest" },
    { pid: 12, ppid: 11, command: "chrome-devtools-mcp" },
    { pid: 13, ppid: 12, command: `${C} --user-data-dir=/x --remote-debugging-pipe` },
    { pid: 14, ppid: 13, command: "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer" },
    { pid: 20, ppid: 1, command: `${C}` },                       // the person's Chrome
    { pid: 30, ppid: 1, command: "claude" },
    { pid: 31, ppid: 30, command: `${C} --user-data-dir=/y` },    // another agent's
  ];
  assert.deepEqual(chromesBelow(10, rows), [13]);
  assert.deepEqual(chromesBelow(99, rows), []);
});

import { initialTeams, STARTER_TEAM } from "./engine.mjs";

test("only an engine without any teams file gets the starter team", () => {
  // load() calls initialTeams only when teams.json is missing; team.json decides the rest.
  assert.deepEqual(initialTeams(null).map((t) => t.name), ["Starter"]);
  assert.deepEqual(initialTeams([]).map((t) => t.name), ["Starter"]);
  const legacy = [{ id: "planner", name: "Ana" }];
  assert.deepEqual(initialTeams(legacy), [{ id: "default", name: "Default", members: legacy }]);
  const s = initialTeams(null)[0];
  assert.deepEqual(s.members.map((m) => [m.role, m.handoffs]), [["Planner", ["builder"]], ["Builder", ["reviewer"]], ["Reviewer", ["builder"]]]);
  assert.ok(s.members.every((m) => m.program === "claude" && m.model === "" && m.capacity === 1));
  assert.notEqual(s, STARTER_TEAM); // a copy: STARTER_TEAM never changes
});

import { parseLoad, loadVerdict, heavyState, niced } from "./engine.mjs";
import fsx from "node:fs";
import osx from "node:os";
import pathx from "node:path";

const SYSCTL = "1\ntotal = 6144.00M  used = 4465.31M  free = 1678.69M  (encrypted)\n{ 10.62 12.82 13.29 }\n12\n";
const LIMITS = { gatePressure: 2, gateSwap: 0.85, gateLoad: 1.5 };

test("parseLoad reads sysctl's numbers", () => {
  assert.deepEqual(parseLoad(SYSCTL), { pressure: 1, ncpu: 12, swapTotal: 6144, swapUsed: 4465.31, load1: 10.62 });
});

test("the load gate: calm, memory, swap, load", () => {
  assert.equal(loadVerdict(parseLoad(SYSCTL), LIMITS), null);
  assert.equal(loadVerdict({ ...parseLoad(SYSCTL), pressure: 2 }, LIMITS).why, "memory");
  assert.equal(loadVerdict({ ...parseLoad(SYSCTL), pressure: 4 }, LIMITS).detail, "memory pressure critical");
  assert.equal(loadVerdict({ ...parseLoad(SYSCTL), swapUsed: 5600 }, LIMITS).why, "swap");
  assert.equal(loadVerdict({ ...parseLoad(SYSCTL), swapUsed: 5600 }, { ...LIMITS, gateSwap: 0 }), null);
  assert.equal(loadVerdict({ ...parseLoad(SYSCTL), load1: 19 }, LIMITS).why, "load");
  assert.equal(loadVerdict({ ...parseLoad(SYSCTL), load1: 17.9 }, LIMITS), null);
});

test("heavyState: live holders and waiters only", () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "heavy-"));
  fsx.symlinkSync("111:ka:r1:5", pathx.join(dir, "slot-1"));
  fsx.symlinkSync("999:kdead:r2:5", pathx.join(dir, "slot-2"));
  fsx.writeFileSync(pathx.join(dir, "wait-222"), "222:kb:r3:6\n");
  fsx.writeFileSync(pathx.join(dir, "wait-998"), "998:kgone:r4:6\n");
  const live = new Set([111, 222]);
  const st = heavyState(dir, (pid) => live.has(pid));
  assert.deepEqual(st.held.map((h) => h.task), ["ka"]);
  assert.deepEqual(st.waiting.map((w) => w.task), ["kb"]);
  fsx.rmSync(dir, { recursive: true, force: true });
});

test("niced wraps argv, and 0 means off", () => {
  assert.deepEqual(niced(["zsh", "-lic", "x"], 10), ["/usr/bin/nice", "-n", "10", "zsh", "-lic", "x"]);
  assert.deepEqual(niced(["zsh"], 0), ["zsh"]);
  assert.deepEqual(niced(["zsh"], 40), ["/usr/bin/nice", "-n", "19", "zsh"]);
});

import { pushSample } from "./engine.mjs";

test("a gate rule set to 0 is off", () => {
  const busy = { pressure: 4, ncpu: 4, load1: 40, swapUsed: 90, swapTotal: 100 };
  assert.equal(loadVerdict(busy, { gatePressure: 0, gateLoad: 0, gateSwap: 0 }), null);
  assert.equal(loadVerdict(busy, { gatePressure: 4, gateLoad: 0, gateSwap: 0 }).why, "memory");
  assert.equal(loadVerdict({ ...busy, pressure: 1 }, { gatePressure: 2, gateLoad: 1.5, gateSwap: 0 }).why, "load");
  assert.equal(loadVerdict({ ...busy, pressure: 1, load1: 1 }, { gatePressure: 2, gateLoad: 1.5, gateSwap: 0.85 }).why, "swap");
});

test("the machine samples keep the last hour", () => {
  let b = null;
  for (let i = 0; i < 400; i++) b = pushSample(b, { t: i, load: i, pressure: 1, swap: 0, gate: 0, busy: 0 });
  assert.equal(b.t.length, 360);
  assert.equal(b.t[0], 40);
  assert.equal(b.load.at(-1), 399);
});

import { blockStep } from "./engine.mjs";

test("a question answered in the terminal: stopped after asking, then working again", () => {
  const r = { blocked: "Pick A or B?" };
  assert.equal(blockStep(r, "working"), null);              // still writing the result: not yet
  assert.deepEqual(blockStep(r, "idle"), { blockPaused: true });
  assert.deepEqual(blockStep(r, "waiting"), { blockPaused: true }); // stopped, a background command still runs
  const paused = { ...r, blockPaused: true };
  assert.equal(blockStep(paused, "idle"), null);
  assert.deepEqual(blockStep(paused, "working"), { blockAnswered: true });
  assert.equal(blockStep({ ...paused, blockAnswered: true }, "working"), null);
  assert.equal(blockStep({}, "working"), null);              // no question asked
});

import { blockedBy, depsText, wouldCycle } from "./engine.mjs";

test("blockedBy: dependencies count as done in Review or Done; gone ones count as done", () => {
  const all = [
    { id: "a", title: "API", column: "doing" },
    { id: "b", title: "Schema", column: "review" },
    { id: "c", title: "Docs", column: "done" },
    { id: "d", title: "UI", column: "todo" },
  ];
  assert.deepEqual(blockedBy({ dependsOn: ["a", "b", "c", "gone"] }, all).map((x) => x.id), ["a"]);
  assert.deepEqual(blockedBy({ dependsOn: ["b", "c"] }, all), []);
  assert.deepEqual(blockedBy({}, all), []);
  assert.deepEqual(blockedBy({ dependsOn: ["a", "d"] }, all).map((x) => x.id), ["a", "d"]);
});

test("depsText says what a task waits for", () => {
  assert.equal(depsText([]), null);
  assert.equal(depsText([{ title: "API", column: "doing" }]), 'Waits for "API" (In progress)');
  assert.equal(depsText([{ title: "API", column: "doing" }, { title: "UI", column: "todo" }]), 'Waits for 2 tasks: "API" (In progress), "UI" (To do)');
});

test("wouldCycle finds loops through dependencies, also indirect ones", () => {
  const all = [{ id: "a", dependsOn: ["b"] }, { id: "b", dependsOn: ["c"] }, { id: "c", dependsOn: [] }, { id: "x", dependsOn: ["x2"] }];
  assert.equal(wouldCycle("c", ["a"], all), true);   // c -> a -> b -> c
  assert.equal(wouldCycle("a", ["c"], all), false);
  assert.equal(wouldCycle("c", ["x"], all), false);  // a dependency that is gone ends the walk
  assert.equal(wouldCycle("a", ["a"], all), true);
});

import { codexDefaults } from "./engine.mjs";
test("codex members run with a writable sandbox unless their own args say otherwise", () => {
  assert.deepEqual(codexDefaults({ program: "codex" }), ["--sandbox", "workspace-write", "--ask-for-approval", "never", "-c", "sandbox_workspace_write.network_access=true"]);
  assert.deepEqual(codexDefaults({ program: "codex", args: ["--sandbox", "read-only"] }), []);
  assert.deepEqual(codexDefaults({ program: "codex", args: ["--full-auto"] }), []);
  assert.deepEqual(codexDefaults({ program: "claude" }), []);
});

import { browserEnv, abDaemons, abTargets } from "./engine.mjs";
test("agent-browser: each run gets its own session and namespace", () => {
  assert.deepEqual(browserEnv("t1", "rabc"), { AGENT_BROWSER_SESSION: "t1-rabc", AGENT_BROWSER_NAMESPACE: "rabc", AGENT_BROWSER_IDLE_TIMEOUT_MS: "600000" });
});
test("agent-browser: a run's daemons come from its namespace's pid files only", () => {
  const root = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "ab-"));
  for (const [ns, name, pid] of [["rone", "t1-rOne", "101"], ["rone", "t1-rOne-b", "102\n"], ["rtwo", "t2-rtwo", "201"]]) {
    fsx.mkdirSync(pathx.join(root, "namespaces", ns, "run"), { recursive: true });
    fsx.writeFileSync(pathx.join(root, "namespaces", ns, "run", `${name}.pid`), pid);
  }
  fsx.writeFileSync(pathx.join(root, "namespaces", "rone", "run", "t1-rOne.sock"), "");
  assert.deepEqual(abDaemons("rOne", root).sort(), [101, 102]);
  assert.deepEqual(abDaemons("rthree", root), []);
  fsx.rmSync(root, { recursive: true });
});
test("agent-browser: stop a daemon and its Chrome, never a reused pid or someone else's Chrome", () => {
  const AB = "/opt/homebrew/lib/node_modules/agent-browser/bin/agent-browser-darwin-arm64";
  const CFT = "/Users/u/.agent-browser/browsers/chrome-156/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
  const rows = psRows([
    `101 1 ${AB}`, `111 101 ${CFT} --remote-debugging-port=0 --user-data-dir=/tmp/agent-browser-chrome-x`, `112 111 ${CFT.replace("MacOS/Google Chrome for Testing", "Helpers/x")} --type=renderer`,
    `201 1 ${AB}`, `211 201 ${CFT} --remote-debugging-port=0`,
    `102 1 /bin/zsh`,  // pid file left over, pid now someone else's
    `300 1 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/u/.herdr/board/chrome-github`,
  ].join("\n"));
  assert.deepEqual(abTargets([101, 102, 999], rows), [101, 111]);
});

test("a member's earlier idle session closes once the member finished a later run", () => {
  const now = 10_000_000;
  const k = { state: "live", status: "done", labels: {} };
  const r1 = { id: "r1", member: "bo", result: { action: "done" }, idleAt: now - 16 * 60000 };
  const r2 = { id: "r2", member: "cy", result: { action: "done" }, idleAt: now - 16 * 60000 };
  const r3 = { id: "r3", member: "bo", result: { action: "done" }, idleAt: now - 16 * 60000 };
  const t = { column: "doing", runs: [r1, r2, r3] };
  assert.equal(closable(t, r1, k, now), true);
  assert.equal(closable(t, r2, k, now), false);
  assert.equal(closable(t, r3, k, now), false);
  assert.equal(closable({ ...t, runs: [r1, r2, { ...r3, result: null }] }, r1, k, now), false);
  assert.equal(closable(t, { ...r1, idleAt: now - 5 * 60000 }, k, now), false);
  assert.equal(closable(t, r1, { ...k, status: "working" }, now), false);
});

test("a session whose run handed off closes after 15 idle minutes, in any column", () => {
  const now = 10_000_000;
  const k = { state: "live", status: "idle", labels: {} };
  const ana = { id: "r1", member: "ana", result: { action: "handoff", to: "greg" }, ended: now - 20 * 60000, idleAt: now - 16 * 60000 };
  const t = { column: "doing", runs: [ana, { id: "r2", member: "greg" }] };
  assert.equal(closable(t, ana, k, now), true);
  assert.equal(closable({ ...t, column: "backlog" }, ana, k, now), true);
  assert.equal(closable(t, { ...ana, idleAt: now - 14 * 60000 }, k, now), false);
  assert.equal(closable(t, ana, { ...k, status: "working" }, now), false);
  assert.equal(closable(t, ana, { ...k, labels: { "herdr.tab": "tb1" } }, now), false);
});

import { prLinksOf } from "./engine.mjs";
test("PR links come from the description and the summaries, once each", () => {
  const t = { description: "See https://github.com/o/r/pull/12 and https://github.com/o/r/pull/12.", runs: [{ result: { summary: "Opened https://github.com/o/r/pull/30" } }, { result: null }] };
  assert.deepEqual(prLinksOf(t), [{ number: 12, url: "https://github.com/o/r/pull/12" }, { number: 30, url: "https://github.com/o/r/pull/30" }]);
});

import { depBranchOf, depRef } from "./engine.mjs";
import { execFileSync } from "node:child_process";

test("one dependency: branch from its branch; none or several: default branch", () => {
  const a = { id: "t-aaaaa11111", board: "b1", title: "Foundation work", worktree: { branch: "board/foundation-11111" } };
  const b = { id: "t-bbbbb22222", board: "b1", title: "No worktree yet!" };
  const other = { id: "t-ccccc33333", board: "b2", title: "Elsewhere" };
  const all = [a, b, other];
  assert.equal(depBranchOf({ board: "b1", dependsOn: [a.id] }, all), "board/foundation-11111");
  assert.equal(depBranchOf({ board: "b1", dependsOn: [b.id] }, all), "board/no-worktree-yet-22222");
  assert.equal(depBranchOf({ board: "b1", dependsOn: [] }, all), null);
  assert.equal(depBranchOf({ board: "b1" }, all), null);
  assert.equal(depBranchOf({ board: "b1", dependsOn: [a.id, b.id] }, all), null);
  assert.equal(depBranchOf({ board: "b1", dependsOn: [other.id] }, all), null);
  assert.equal(depBranchOf({ board: "b1", dependsOn: ["gone"] }, all), null);
});

test("depRef prefers the pushed branch, the local one when ahead, null when missing", async () => {
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "deps-"));
  const g = (cwd, ...a) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { stdio: "pipe" }).toString().trim();
  try {
    const origin = pathx.join(tmp, "origin.git"), repo = pathx.join(tmp, "repo");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    g(repo, "commit", "-q", "--allow-empty", "-m", "root");
    g(repo, "remote", "add", "origin", origin);
    g(repo, "push", "-q", "origin", "main");
    assert.equal(await depRef(repo, "board/dep-1"), null);
    g(repo, "branch", "board/dep-1");
    assert.equal(await depRef(repo, "board/dep-1"), "board/dep-1");
    g(repo, "push", "-q", "origin", "board/dep-1");
    assert.equal(await depRef(repo, "board/dep-1"), "origin/board/dep-1");
    g(repo, "checkout", "-q", "board/dep-1");
    g(repo, "commit", "-q", "--allow-empty", "-m", "unpushed");
    assert.equal(await depRef(repo, "board/dep-1"), "board/dep-1");
    // pushed only (local branch gone), and pushed ahead of a stale local one
    g(repo, "push", "-q", "origin", "board/dep-1");
    g(repo, "checkout", "-q", "main");
    g(repo, "branch", "-q", "-f", "board/dep-1", "main");
    assert.equal(await depRef(repo, "board/dep-1"), "origin/board/dep-1");
    g(repo, "branch", "-q", "-D", "board/dep-1");
    g(repo, "update-ref", "-d", "refs/remotes/origin/board/dep-1");
    assert.equal(await depRef(repo, "board/dep-1"), "origin/board/dep-1");
  } finally { fsx.rmSync(tmp, { recursive: true, force: true }); }
});

test("a board is forgotten only when its folder is gone long enough, unused and not shown", async () => {
  const { staleBoards, GONE_MS } = await import("./engine.mjs");
  const boards = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }];
  const tasks = [{ board: "b" }];
  const spaces = { sp1: { board: "c" }, sp2: { board: "d", taskWorktree: true } };
  const now = 1_000_000;
  const gone = { a: now - GONE_MS, b: now - GONE_MS, c: now - GONE_MS, d: now - GONE_MS, e: now - GONE_MS + 1 };
  assert.deepEqual(staleBoards(boards, tasks, spaces, gone, now), ["a", "d"]);
  assert.deepEqual(staleBoards(boards, [], {}, {}, now), []);
});

test("the task folder is trusted for Claude Code once, keeping the rest of its config", async () => {
  const { trustForClaude } = await import("./engine.mjs");
  const fsx = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmp = fsx.mkdtempSync(path.join(os.tmpdir(), "trust-"));
  try {
    const file = path.join(tmp, ".claude.json");
    fsx.writeFileSync(file, JSON.stringify({ keep: 1, projects: { "/x/tasks": { allowedTools: ["a"] } } }), { mode: 0o600 });
    assert.equal(trustForClaude("/x/tasks", file), true);
    const conf = JSON.parse(fsx.readFileSync(file, "utf8"));
    assert.deepEqual(conf, { keep: 1, projects: { "/x/tasks": { allowedTools: ["a"], hasTrustDialogAccepted: true } } });
    assert.equal(fsx.statSync(file).mode & 0o777, 0o600);
    assert.equal(trustForClaude("/x/tasks", file), false);
    fsx.writeFileSync(file, "{ not json");
    assert.equal(trustForClaude("/x/tasks", file), false);
    assert.equal(fsx.readFileSync(file, "utf8"), "{ not json");
    const fresh = path.join(tmp, "none", ".claude.json");
    fsx.mkdirSync(path.dirname(fresh));
    assert.equal(trustForClaude("/y", fresh), true);
    assert.deepEqual(JSON.parse(fsx.readFileSync(fresh, "utf8")), { projects: { "/y": { hasTrustDialogAccepted: true } } });
  } finally { fsx.rmSync(tmp, { recursive: true, force: true }); }
});

import { staleRun } from "./engine.mjs";

test("a run is stale when its member is not the assignee, or the task went to Backlog or To do", () => {
  const live = { id: "r1", member: "bo" };
  assert.equal(staleRun({ column: "doing", assignee: "bo", runs: [live] }), null);
  assert.equal(staleRun({ column: "doing", assignee: "ana", runs: [live] }), live);
  assert.equal(staleRun({ column: "todo", assignee: "bo", runs: [live] }), live);
  assert.equal(staleRun({ column: "backlog", assignee: "bo", runs: [live] }), live);
  assert.equal(staleRun({ column: "review", assignee: "bo", runs: [live] }), null);
  assert.equal(staleRun({ column: "doing", assignee: "ana", runs: [{ ...live, ended: 1 }] }), null);
  assert.equal(staleRun({ column: "doing", assignee: "ana", runs: [{ ...live, result: { action: "handoff" } }] }), null);
});

test("a task whose last run was stopped or reassigned is not a stranded hand-off", () => {
  const off = { id: "r1", member: "ana", result: { action: "handoff", to: "bo" }, ended: 1 };
  assert.equal(stranded({ column: "doing", assignee: "bo", runs: [off] }, null), true);
  assert.equal(stranded({ column: "doing", assignee: "bo", runs: [off, { id: "r2", member: "bo", ended: 2, exit: "stopped" }] }, null), false);
  assert.equal(stranded({ column: "doing", assignee: "bo", runs: [off, { id: "r2", member: "bo", ended: 2, exit: "parked until #5637 merges" }] }, null), false);
  assert.equal(stranded({ column: "doing", assignee: "ana", runs: [{ id: "r2", member: "bo", ended: 2, exit: "reassigned" }] }, null), false);
});

test("an idle session of a run that ended without a result closes in any column", () => {
  const now = 10_000_000;
  const k = { state: "live", status: "done", labels: {} };
  const r = { id: "r1", member: "bo", ended: now - 20 * 60000, exit: "handed to Ana for the decision gate", result: null, idleAt: now - 16 * 60000 };
  assert.equal(closable({ column: "doing", runs: [r] }, r, k, now), true);
  assert.equal(closable({ column: "backlog", runs: [r] }, r, k, now), true);
  assert.equal(closable({ column: "doing", runs: [r] }, { ...r, idleAt: now - 5 * 60000 }, k, now), false);
  assert.equal(closable({ column: "doing", runs: [r] }, r, { ...k, labels: { "herdr.tab": "tb1" } }, now), false);
  assert.equal(closable({ column: "doing", runs: [r] }, { ...r, ended: null }, k, now), false);
});

import { holdsSlot, releasable, handoffTargets, plannerOf } from "./engine.mjs";

test("a run waiting for the person's answer holds no slot", () => {
  assert.equal(holdsSlot({ id: "r1" }), true);
  assert.equal(holdsSlot({ id: "r1", blocked: "Which threshold?" }), false);
  assert.equal(holdsSlot({ id: "r1", blocked: "Which threshold?", blockAnswered: true }), true);
  assert.equal(holdsSlot(null), false);
});

test("only a blocked, idle or gone run ends on a reassign or a move; a working one goes on", () => {
  for (const st of [null, "idle", "done", "blocked"]) assert.equal(releasable(st), true, st);
  for (const st of ["working", "limited", "waiting"]) assert.equal(releasable(st), false, st);
});

test("every member may hand back to the Planner, besides its own hand-offs", () => {
  const team = [
    { id: "planner", name: "Ana", role: "Planner", handoffs: ["bo", "greg"] },
    { id: "bo", name: "Bo", role: "Builder", handoffs: ["cy"] },
    { id: "cy", name: "Cy", role: "Reviewer", handoffs: ["bo", "planner"] },
    { id: "greg", name: "Greg", role: "Griller", handoffs: ["Ana", "bo"] },
  ];
  const names = (m) => handoffTargets(m, team).map((x) => x.name);
  assert.equal(plannerOf(team).name, "Ana");
  assert.deepEqual(names(team[1]), ["Cy", "Ana"]);
  assert.deepEqual(names(team[2]), ["Bo", "Ana"]);
  assert.deepEqual(names(team[3]), ["Ana", "Bo"]);
  assert.deepEqual(names(team[0]), ["Bo", "Greg"]);
  assert.deepEqual(handoffTargets(team[1], team.filter((x) => x.id !== "planner")).map((x) => x.name), ["Cy"]);
});

// ---- fallback programs at a usage limit ----
import { codexLimitOf, pickProgram, switchTarget, chainOf, asMember, cleanFallbacks, transcriptTail, findTranscript, claudeProjectDir, runProgram } from "./engine.mjs";
const fs = fsx, os = osx, path = pathx;
const NOW = new Date("2026-12-01T17:00:00").getTime();
const BO = { id: "bo", name: "Bo", program: "claude", model: "claude-opus-5-5", args: ["--disallowedTools=x"],
  fallbacks: [{ program: "codex", model: "gpt-6.1-sol", args: ["-c", "mcp_servers.x.enabled=false"] }] };

test("codex: the limit line at the bottom, with its reset", () => {
  const screen = "• I changed the parser.\n■ You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 3:05 PM.\n\n› Ask Codex to do anything\n  gpt-6.1-sol · 80% context left";
  assert.deepEqual(codexLimitOf(screen), { until: "3:05 PM", auto: false });
});
test("codex: a limit it got past is no limit", () => {
  assert.equal(codexLimitOf("■ You've hit your usage limit. try again at 3:05 PM.\n• Continuing with the tests"), null);
});
test("codex: no limit line", () => {
  assert.equal(codexLimitOf("• All tests pass.\n› "), null);
  assert.equal(codexLimitOf("Usage limit reached · continuing automatically at 10pm"), null);
});
test("resetAt reads both programs' times", () => {
  const at = (x) => new Date(resetAt(x, NOW));
  assert.equal(at("10pm").getHours(), 22);
  assert.equal(at("3:05 PM").getMinutes(), 5);
  assert.equal(at("10pm (Europe/Berlin)").getHours(), 22);
  assert.equal(at("9am").getDate(), 2); // earlier today: tomorrow's
  assert.equal(at("Dec 2nd, 2026 3:05 PM").getDate(), 2);
  assert.equal(resetAt("soon", NOW), null);
});
test("chainOf: the first choice, then the fallbacks, never twice", () => {
  assert.deepEqual(chainOf(BO).map((e) => e.program), ["claude", "codex"]);
  assert.deepEqual(chainOf({ program: "codex", fallbacks: [{ program: "codex" }, { program: "claude" }] }).map((e) => e.program), ["codex", "claude"]);
  assert.deepEqual(chainOf({ program: "claude" }).map((e) => e.program), ["claude"]);
});
test("asMember: model and arguments go with the program", () => {
  const m = asMember(BO, chainOf(BO)[1]);
  assert.equal(m.program, "codex");
  assert.equal(m.model, "gpt-6.1-sol");
  assert.deepEqual(m.args, ["-c", "mcp_servers.x.enabled=false"]);
  assert.equal(m.name, "Bo");
});
test("pickProgram: the first program not at a limit", () => {
  assert.equal(pickProgram(BO, {}, NOW).entry.program, "claude");
  assert.equal(pickProgram(BO, { claude: { until: NOW + 3600000, text: "6pm" } }, NOW).entry.program, "codex");
  assert.equal(pickProgram(BO, { claude: { until: NOW - 3600000, text: "4pm" } }, NOW).entry.program, "claude");
  const both = pickProgram(BO, { claude: { until: NOW + 7200000, text: "7pm" }, codex: { until: NOW + 3600000, text: "6pm" } }, NOW);
  assert.equal(both.wait, "Waits for the usage limit to reset at 6pm");
  // Without a fallback, a Codex limit does not stop a Claude member.
  assert.equal(pickProgram({ program: "claude" }, { codex: { until: NOW + 3600000, text: "6pm" } }, NOW).entry.program, "claude");
  assert.match(pickProgram({ program: "claude" }, { claude: { until: NOW + 3600000, text: "6pm" } }, NOW).wait, /6pm/);
});
test("switchTarget: far resets move, near ones wait, Codex always moves", () => {
  const gates = { claude: { until: NOW + 5 * 3600000, text: "10pm" } };
  const run = (program, limit) => ({ program, limit });
  assert.equal(switchTarget(BO, run("claude", { until: "10pm" }), gates, NOW + 5 * 3600000, 30, NOW)?.program, "codex");
  assert.equal(switchTarget(BO, run("claude", { until: "5:10pm", auto: true }), gates, NOW + 10 * 60000, 30, NOW), null);
  // Claude stopped at the limit (auto-continue cancelled): it would not go on by itself.
  assert.equal(switchTarget(BO, run("claude", { until: "5:10pm", auto: false }), gates, NOW + 10 * 60000, 30, NOW)?.program, "codex");
  assert.equal(switchTarget(BO, run("claude", { until: null }), gates, null, 30, NOW)?.program, "codex");
  assert.equal(switchTarget(BO, run("claude", null), gates, null, 30, NOW), null);
  // Codex at its limit moves back to Claude when Claude is free.
  assert.equal(switchTarget(BO, run("codex", { until: "5:10pm" }), { codex: { until: NOW + 600000, text: "x" } }, NOW + 600000, 30, NOW)?.program, "claude");
  // Both at a limit: nowhere to go.
  assert.equal(switchTarget(BO, run("codex", { until: null }), { ...gates, codex: { until: NOW + 600000, text: "x" } }, null, 30, NOW), null);
  // No fallback: stays.
  assert.equal(switchTarget({ program: "claude" }, run("claude", { until: null }), gates, null, 30, NOW), null);
  // A run from before programs were recorded: its member's program.
  assert.equal(runProgram({}, BO), "claude");
});
test("cleanFallbacks: programs once, not the first choice, at most three", () => {
  assert.deepEqual(cleanFallbacks([{ program: "codex", model: " m ", args: [1] }, { program: "codex" }, { program: "claude" }, { program: "" }], "claude"),
    [{ program: "codex", model: "m", args: ["1"] }]);
  assert.deepEqual(cleanFallbacks(undefined, "claude"), []);
});
test("transcriptTail: Claude Code and Codex lines as text", () => {
  const claude = [
    { type: "user", message: { role: "user", content: "Fix the parser" } },
    { type: "assistant", message: { content: [{ type: "text", text: "Looking." }, { type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", content: "2 failing" }] } },
    { type: "api-request" },
  ].map((o) => JSON.stringify(o)).join("\n");
  const c = transcriptTail(claude);
  assert.match(c, /User: Fix the parser/);
  assert.match(c, /Agent ran Bash: \{"command":"npm test"\}/);
  assert.match(c, /Result: 2 failing/);
  const codex = [
    { type: "session_meta", payload: { cwd: "/x" } },
    { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "system stuff" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "I will run the tests." }] } },
    { type: "response_item", payload: { type: "function_call", name: "shell", arguments: "{\"cmd\":\"npm test\"}" } },
    { type: "response_item", payload: { type: "function_call_output", output: "ok" } },
  ].map((o) => JSON.stringify(o)).join("\n");
  const x = transcriptTail(codex);
  assert.doesNotMatch(x, /system stuff/);
  assert.match(x, /Agent: I will run the tests\./);
  assert.match(x, /Agent ran shell/);
  assert.equal(transcriptTail(Array.from({ length: 100 }, (_, i) => JSON.stringify({ type: "user", message: { content: `m${i} ${"x".repeat(500)}` } })).join("\n"), 40, 5000).split("\n\n").length <= 10, true);
});
test("findTranscript: the session that started with the run, in its folder", () => {
  if (process.env.CLAUDE_CONFIG_DIR || process.env.CODEX_HOME) return;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "board-tr-"));
  const cwd = "/Users/me/.herdr/worktrees/app/board-x";
  const since = Date.now();
  const cdir = claudeProjectDir(cwd, home);
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, "a.jsonl"), "{}\n");
  assert.equal(findTranscript("claude", cwd, since, home), path.join(cdir, "a.jsonl"));
  assert.equal(findTranscript("claude", "/elsewhere", since, home), null);
  const d = new Date(since);
  const xdir = path.join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  fs.mkdirSync(xdir, { recursive: true });
  fs.writeFileSync(path.join(xdir, "rollout-1.jsonl"), JSON.stringify({ type: "session_meta", payload: { cwd: "/other" } }) + "\n");
  fs.writeFileSync(path.join(xdir, "rollout-2.jsonl"), JSON.stringify({ type: "session_meta", payload: { cwd } }) + "\n");
  assert.equal(findTranscript("codex", cwd, since, home), path.join(xdir, "rollout-2.jsonl"));
  assert.equal(findTranscript("claude", cwd, since + 3600000, home), null); // older than the run
  fs.rmSync(home, { recursive: true, force: true });
});

import { screenVerdict } from "./engine.mjs";
test("a run with no status: its screen says whether it works", () => {
  const Q = 180000;
  const start = 1000;
  // Never moved: working within the window, then not started.
  let v = screenVerdict(undefined, "Trust this folder? 1. Yes", start + 61000, start, Q);
  assert.equal(v.verdict, "working");
  v = screenVerdict(v.seen, "Trust this folder? 1. Yes", start + Q + 1, start, Q);
  assert.equal(v.verdict, "unstarted");
  // A spinner timer that ticks: working, however long the run.
  let w = screenVerdict(undefined, "✳ Ideating… (1m 0s)", start + 61000, start, Q);
  for (let s = 62; s < 1000; s += 2) w = screenVerdict(w.seen, `✳ Ideating… (${s}s)`, start + s * 1000, start, Q);
  assert.equal(w.verdict, "working");
  // It then stops and the screen stays still: quiet, not "not started".
  const at = start + 1000 * 1000;
  w = screenVerdict(w.seen, "❯ ", at, start, Q);
  assert.equal(w.verdict, "working");
  w = screenVerdict(w.seen, "❯ ", at + Q + 1, start, Q);
  assert.equal(w.verdict, "quiet");
});

import { pluginSkillLinks } from "./engine.mjs";
test("plugin skills a brief names link to the user-scope install", () => {
  const installed = { plugins: {
    "p-dev@productive": [{ scope: "project", installPath: "/c/p-dev/1.4.4", projectPath: "/x" }, { scope: "user", installPath: "/c/p-dev/1.5.1" }],
    "p-plain@productive": [{ scope: "user", installPath: "/c/p-plain/1.0.0" }],
  } };
  const has = new Set(["/c/p-dev/1.5.1/skills/grill-me/SKILL.md", "/c/p-dev/1.4.4/skills/old/SKILL.md"]);
  const briefs = ["- `grill-me` (`p-dev:grill-me`). Use it.", "Run /p-plain:build then email:password", "p-dev:old is only in a project install", null];
  assert.deepEqual(pluginSkillLinks(briefs, installed, (f) => has.has(f)), { "p-dev-grill-me": "/c/p-dev/1.5.1/skills/grill-me" });
  assert.deepEqual(pluginSkillLinks(briefs, null, () => true), {});
});
