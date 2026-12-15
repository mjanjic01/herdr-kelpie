# The Herdr board on this machine

Herdr is a desktop app for terminals and coding agents. Its board is a kanban
board with the columns Backlog, To do, In progress, Review and Done. A team of
agents works on the tasks and hands each task from one member to the next.

This machine runs its own board engine: a small program that the launchd
service `dev.herdr.board` keeps running. The engine starts the team members,
reads the results they write, and hands tasks on. It works while the Herdr app
on the Mac is closed. The Herdr app only shows the boards and sends changes.

## Boards and teams

- A board belongs to one checkout: the top folder of a git repository, or of
  one of its worktrees, or a plain folder. Two worktrees of one repository
  have two boards.
- The worktrees that the board makes for its own tasks (branches that start
  with `board/`, under `~/.herdr/worktrees/`) are never boards.
- This machine keeps a library of named teams. Each board uses one team.
  Several boards can use the same team, and each board has its own capacity.
- Member names are matched within the team of the task's board.

## The folder

```
~/.herdr/board/
  board.json            a summary of the boards, teams and tasks (read only)
  state.json            everything, for the Herdr app (read only)
  inbox/                requests to the engine: write here
    <name>.json           one request (see below)
    .claimed/             requests the engine is processing now (do not touch)
    done/<name>.json      the answer to a request it carried out
    failed/<name>.json    the answer to a request it refused, with the reason
  tasks/<task id>/      one folder per task
    brief.md              what the current team member was told
    result.<run>.json     how a member finished its part (written by the member)
    plan.md, changes.md, review.md   notes the members leave for each other
    files/                files attached to the task
  tasks.json boards.json teams.json settings.json   the engine's own files
  engine/               the engine program (the Herdr app updates it)
  engine.log            what the engine did
```

Only write to `inbox/`. The engine writes everything else.

## Read the board

Read `board.json`. It holds:

- `boards`: one entry per board. Each has `folder`, `team`, `pick_up`,
  `worktrees`, and `open`. `open` is true when a Herdr space shows the board.
  A space shows the board of the folder that its first terminal is in when
  the space first shows a board. It keeps that board while it is open, also
  if that terminal moves into a task's worktree later.
  `members` lists the team: name, role, program, model, `tasks_at_once` and
  `hands_off_to`.
- `teams`: the team library, with the member names of each team.
- `columns`: the column ids `backlog`, `todo`, `doing`, `review`, `done`.
- `autopilot`: if true, hand-offs and requests for `doing` start agents.
- `tasks`: one entry per task. Each has `id`, `title`, `board` (its folder),
  `team`, `column` and `assignee`. `working` is the agent status while one
  runs: `working`, `blocked`, `done`, `idle`, `starting` or `limited`.
  `limited` means that Claude Code waits for a usage limit to reset and
  continues by itself. `limit` is `{ until, auto, program, seen }` or null:
  `until` is the reset time as the program prints it ("10pm", "3:05 PM") or
  null, `auto` is false when the program stopped at the limit (Codex always
  stops), `program` is the run's program, and `seen` is when the engine first
  saw the limit. `attention` is a note for the person, or null. It also has
  `worktree`, `task_folder`, `recent` (the last history lines) and `updated`.

The engine updates `board.json` within a few seconds of a change.

### Where the time went

To analyse how the board works (why tasks wait, how long agents wait for the
person, how full their context gets), read `state.json`. Its `tasks` keep
every run in `runs`. Times are milliseconds since 1970.

- `run.end` is `{ at, reason, note? }`. The reason is one of `result`,
  `stopped`, `reassigned`, `moved`, `gone` (the terminal ended with no
  result), `limit-switch`, `restart`, `answered` or `other`. If the old free
  text says more, `note` keeps it.
- `run.events` lists what happened during the run, as `{ at, kind }`:
  - `asked` and `answered`: a question the agent asked through a `blocked`
    result, and the answer.
  - `prompt` and `prompt-cleared`: the terminal waits for the person, for a
    question or a permission.
  - `stall` and `stall-cleared`: the agent had not started, or stopped
    without writing a result.
  - `limit` (with `program` and `until`) and `limit-cleared`.
  - `slot` and `slot-cleared`: the agent waited for a browser slot.
  If a span is still open at the end of the run, the end of the run closes it.
- `run.context` is `{ peak, last, window, compactions }`, and `run.tokens` is
  `{ in, cachedIn, out }`. The engine reads them from the agent's transcript
  once a minute (numbers only). Each compaction is `{ at, preTokens, ms,
  trigger }`. Codex gives the `window`. For Claude Code, `window` is null.
- `task.waits` lists the times the task sat in In progress with no run, as
  `{ from, to, why, text }`. `to` is null while it still waits. `why` is one
  of `gate-memory`, `gate-load`, `limit`, `member`, `deps`, `folder`, `slot`
  or `queue`.

Runs from before these records have only `history` lines for the same
facts.

## Write a request

A request is one JSON object in one file. To write one:

1. Write the JSON to a file whose name starts with a dot, in `inbox/`.
2. Rename that file to a name that ends in `.json`. Use a unique name, for
   example with a timestamp.

The engine skips files whose names start with a dot, so it never reads a
half-written file. It applies a request within about a second.

```sh
d=~/.herdr/board/inbox
printf '%s' '{"title": "Fix the login redirect", "folder": "/Users/me/code/app"}' > "$d/.req.tmp"
mv "$d/.req.tmp" "$d/login-$(date +%s).json"
```

Every request can have `"from"`: a short label for who sent it, for example
`"from": "a Claude session"`. The engine writes it in the task history.

### Create a task

The default operation. Fields:

| Field | Required | Meaning |
|---|---|---|
| `title` | yes | A short title. |
| `folder` | yes | The absolute path, on this machine, of the repository or worktree. The task goes on the board of the checkout that holds this folder. |
| `description` | no | Markdown: what to do, where, and how to know it is done. |
| `assignee` | no | A member name from that board's team. |
| `column` | no | `backlog`, `todo` (default) or `doing`. Only `doing` starts anyone. It needs an assignee, Autopilot on, and an open Herdr space that shows the board. Otherwise the task goes to `todo` and the answer says why. |
| `dependsOn` | no | Tasks this one waits for: a list of task ids, or exact titles on the same board. It starts (by hand, by a hand-off or by Pick up) only when every one is in `review` or `done`. Ids from another board, and loops, are refused. |

```json
{"title": "Write the README", "description": "Install, usage, one example.", "folder": "/Users/me/code/cli", "assignee": "Ana", "from": "a Claude session"}
```

A new folder gets a new board, with the first team in the library.

### Move, assign, add a note

```json
{"op": "move", "id": "k1a2b3c4d5e6", "column": "review"}
{"op": "assign", "id": "k1a2b3c4d5e6", "assignee": "Bo"}
{"op": "note", "id": "k1a2b3c4d5e6", "text": "The API key is in 1Password."}
```

If the previous member's run is blocked, idle or gone, an `assign` to someone
else ends that run. If the task is in `doing`, the new assignee starts. A
move to `backlog` or `todo` ends such a run too and clears its note. The answer
names the member whose run ended in `ended`. A working run goes on, and the
answer's `warning` says so.

A run that waits for the person's answer to its question does not count toward
its member's "Tasks at once". The member takes other work meanwhile.

Every member can hand a task back to the team's Planner for a decision. The
Planner does not have to be in the member's own hand-off list. After a
hand-off, the engine closes the member's session once it is idle for the machine setting `closeHandoff` ("Close handed-off sessions", default 15 minutes; 0 = never). A stopped run's session closes the same way.

A `stop` (`{"op": "stop", "id": "…", "how": "a reason"}`) ends the run and
its session. The task then waits for a Start or a move: the engine does not
start the member again by itself.

A move to `doing` starts the assignee under the same rules as a create. If the
assignee's own run is still on the task, nothing starts and the answer's
`warning` says so. A task
whose dependencies are not in `review` or `done` yet waits instead: the answer
says what it waits for, and it starts by itself once they are. Change its
dependencies with `{"op": "update", "id": "…", "patch": {"dependsOn": ["k…"]}}`.
In `board.json`, each task lists `depends_on` and `waits_for`.

## Answers

The engine moves each request to `.claimed/`, carries it out, and writes the
answer to `done/<name>.json` or `failed/<name>.json`:

```json
{ "ok": true, "id": "k1a2b3c4d5e6", "board": "/Users/me/code/app", "team": "Default", "column": "todo", "started": false, "request": { ... }, "at": "..." }
```

- `warning`: something the person must know, for example that no Herdr space
  shows the board yet.
- `repeated: true`: the same request file was carried out before. Nothing
  changed.
- `error` (in `failed/`): why the engine refused the request.

Answers older than a day are deleted.

## The watchdog

A team can have one member whose role is "Watchdog". That member never works on a task, and nobody hands a task to it. For each board that turns it on (board setting `watchdog`, off by default; the switch on the watchdog pill in the board's header), the engine keeps one long-running session of it, in the background like a board agent without a tab. The person opens it from the board's header (a peek, which can also keep it as a tab) and talks to it there. When it asks the person something, the board shows "<name> needs you" with a sound.

The engine tells the session what happens on the board, as messages that start with `[board event]`:

- A task stops for the person: a member's blocked result, the pause after six hand-offs between the same two members, a run that ended without a result, or the run limit. A stop waits 45 seconds first, so the person can answer first.
- A task in Review has a pull request that is new, or whose review, mergeability or state changed.

It types only while the session is idle (`hc send --if idle`), never into a question, and sends what piled up as one message. A stop that ended before then is dropped. Text in an event that an agent wrote is quoted with ">"; the session's brief says that only unmarked messages come from the person.

The session runs Claude Code (`--permission-mode auto`) or Codex (`--sandbox danger-full-access --ask-for-approval never`), with a full shell. It acts as its brief says, through its shell and this inbox (with "from": "<name> (Watchdog)"). The engine blocks one thing: typing into a member's terminal. The `hc` on its PATH refuses `send`, and Claude Code also denies it. Its brief is `watchdog/<board id>/brief.md`, and it keeps its own notes in `watchdog/<board id>/notes.md`, which a new session reads first.

To show what a task waits for outside the team, the session writes `{"op": "watch-waiting", "id": "<task id>", "text": "a reviewer's review of #7350"}`; the card shows it until the task or its pull request changes. A task that waits for something outside the board belongs in Backlog (pick-up never takes it from there). With `"pr": "<GitHub pull request URL>"`, the engine checks that pull request every 3 minutes, and when it merges or closes, it clears the wait and tells the session, which moves the task back. The session's brief also explains how the board works (columns, Autopilot, pick-up, hand-offs, dependencies), with the board's settings when the session started. To ask the person, the session writes the question in its session and sends `{"op": "watch-ask", "board": "<board id>", "question": "...", "id": "<task id>"}`: the board rings once, shows the watchdog as needing the person, puts the question on the task's card (with `id`), and holds board events until the person answers in the session. `{"op": "watch-session", "board": "<board id or folder>", "action": "start" | "restart" | "stop"}` starts, restarts or stops the session. When the session ends (for example its tab is closed after it was kept as one), it stays stopped until it is started again. Turning the board's switch off, removing the watchdog from the team, or Autopilot off ends it. Removing the board (or the engine forgetting it) ends it and deletes `watchdog/<board id>/`. The session survives an engine restart and a closed Herdr window.

## Rules

- If you are a member of the board team (your first message says that the
  Herdr board coordinates you), do not write requests unless the person asks.
- Only `doing` starts an agent. If the person did not ask to start the work
  now, use `todo`.
- Use absolute paths for `folder`.
- Do not edit the engine's files, the answers or the task folders.

## Secrets

A team member can have secrets: access tokens, passwords and the like. The
member lists only their names (`secrets: ["GITHUB_TOKEN"]`). The values stay in
this machine's macOS Keychain, under the service `herdr-board`, and never go
into `board.json`, the state files, a brief or the inbox. When the engine starts
that member, the agent gets the values as environment variables, and its brief
names them. You set the values in the Teams window. Requests in the inbox
cannot set, read or list secret values.

## Usage limits and fallback programs

Each member has a first program (`program`, `model`, `args`) and can have
fallback programs (`fallbacks`: a list of `{ program, model, args }`). In
`board.json`, `members[].fallbacks` lists their names. The engine finds a
usage limit on a run's screen: Claude Code's "usage limit reached" lines and
Codex's "You've hit your usage limit". Then:

- That program is at its limit on this machine until the reset, plus 5
  minutes. A new start of a member uses the member's first program that is not
  at its limit. A member whose programs are all at their limit waits, and its
  card says "Waits for the usage limit to reset at <time>". A Start by the
  person still uses the first program.
- A run that stays at the limit for a minute moves to the member's next free
  program when the reset is further away than the machine setting
  `limitSwitch` (minutes, default 30, 0 = always). A Codex run always moves,
  because Codex does not continue by itself. The engine writes
  `tasks/<id>/handover.<run>.md` (the run's last screen, `git status`, the
  diff stat, the branch's commits and the end of its transcript), ends the run
  and starts the same member on the other program. Its brief starts with
  "You take over from <program>". The task history says "<name> hit the
  <program> usage limit and goes on with <program>".
- This happens only with Autopilot on. A member without a fallback waits for
  the reset as before.

## Heavy jobs and a busy machine

Browser, e2e and Playwright suites are heavy. Several at once can make a
machine so slow that it drops off the network. The board limits them in three
ways:

- **Agents run at low priority.** Every agent, and everything it starts, runs
  under `nice -n 10` (the machine setting `niceness`, 0 turns it off). The
  machine stays responsive to ssh and the network.
- **Browser slots.** Run a suite through `"$BOARD_HEAVY"`, the board's
  `board-heavy` script (in `bin/` here): `"$BOARD_HEAVY" <your test command>
  --workers=$BOARD_WORKERS`. It waits until one of the machine's slots is free
  (the machine setting `heavySlots`, default 1), runs the suite at low
  priority, and frees the slot when it ends. While it waits, the task's card
  says "Waits for a browser slot (held by …)". `$BOARD_WORKERS` is the board's
  "Browsers per test run" (the `workers` setting, default 4): how many browsers
  one run may open at once, not how many agents work at once (that is each
  member's "Tasks at once"). The same number is in `PLAYWRIGHT_WORKERS`,
  `PW_WORKERS` and `E2E_WORKERS`.
- **The load gate.** While the kernel reports memory pressure (warning or
  critical) or the 1-minute load is over 1.5 × the cores, the engine starts
  nothing new on this machine: no hand-offs, pick-ups or waiting starts.
  Running work goes on, and a Start by the person still works. Cards say
  "Waits: <machine> is busy (memory)", and the board's header says "busy". It
  opens after two calm checks in a row. The machine settings `gatePressure`
  (2), `gateLoad` (1.5) and `gateSwap` (0: off, because macOS keeps swap once
  it grew) set the limits; 0 turns a rule off.

The person sees and sets all this in the board's **Machine…** window: the last
hour of load per core, memory pressure and swap (with the gate's limits and the
times it was closed), the gate and the browser slots right now, and the machine
settings above plus the run limit. The engine writes those numbers to
`machine.json` here about every 10 seconds, apart from `state.json`.

## Browsers for agents (agent-browser)

Members can drive Chrome with `agent-browser` from the shell instead of the
chrome-devtools MCP tools: say so in their brief. The engine gives every run
its own browser:

- `AGENT_BROWSER_SESSION` is `<task>-<run>`, and `AGENT_BROWSER_NAMESPACE` is
  the run id. A `close --all` in one run cannot reach another run's browsers.
- `AGENT_BROWSER_IDLE_TIMEOUT_MS` is 600000. A daemon (the agent-browser
  background process) with no command for 10 minutes ends by itself.
- When a run writes its result or ends, the engine stops that run's daemons
  and their Chrome. It finds them through the pid files in
  `~/.agent-browser/namespaces/<run>/run/`. It never stops other runs'
  browsers, the person's Chrome or the board's Chrome profiles. The log line
  is "closed agent-browser <pid> of run <run>".

Inside Codex's `workspace-write` sandbox, `agent-browser` from the shell does
not work: Chrome cannot start there. Codex members can use `agent-browser mcp`
as an MCP server, because MCP servers run outside the sandbox. Codex does not
pass the agent's environment to MCP servers, so the server's configuration
must forward the session: `env_vars = ["AGENT_BROWSER_SESSION",
"AGENT_BROWSER_NAMESPACE", "AGENT_BROWSER_IDLE_TIMEOUT_MS"]`.
