<p align="center"><img src="kelpie.png" width="160" alt="Kelpie"></p>

# Kelpie

Kelpie is a software factory for coding agents in the [Herdr](https://herdr.dev) app. It is a kanban board where teams of agents plan, build, review and test your work. Each repository or worktree folder gets a board with five columns: Backlog, To do, In progress, Review, Done. A team of agents works the tasks. Each member has a name, a role, a brief and a program: any coding agent that Herdr can start. The members hand each task on to the next. If a card says it needs you, you step in.

## Set it up with your agent

Copy this prompt into Claude Code or Codex:

```text
Set up Kelpie for me. Read https://raw.githubusercontent.com/mjanjic01/herdr-kelpie/main/AGENT-SETUP.md and follow it.
```

Your agent checks your machine and tells you what Kelpie installs. It asks
before it installs anything. Then it sets up your team and your first board
with you, starts a first small task, and shows you how to follow the agents.
[AGENT-SETUP.md](AGENT-SETUP.md) is the guide it follows. To set it up by
hand, see Install below.

## Screenshots

| | |
|---|---|
| ![The board](screenshots/board.png) | ![The settings menu](screenshots/settings-menu.png) |
| The board: a task that needs you (with Unblock ↗), one waiting while the machine is busy, one working on its own branch, a pull request chip, and Codex reviewers | The board settings menu: Pick up, Worktrees, the board's team, and the Teams, Boards and Machine settings windows |
| ![A task](screenshots/task.png) | ![Teams with a Codex member](screenshots/teams.png) |
| A task: its id (click to copy), description, pull requests, and its runs on a timeline: who worked on it, on which program and for how long, with the time spent waiting for you hatched and a band where the machine was too busy to start the next agent. A click on a run shows its result and session; the actions are grouped, with Delete under More | The Teams window: a Codex member, its model from Codex's own list, tasks at once, and who it hands off to |
| ![The Machine window](screenshots/machine.png) | ![A task's files](screenshots/files.png) |
| The Machine window: the last hour's load, memory and swap, the browser slots, and the settings: Autopilot, Tabs and the rest for task agents, when to pause new starts, and browsers | A task's files: the brief, plan, grill and review notes, test logs, long hand-off notes and results the agents leave in its folder, with a preview |

![The full timeline of a task](screenshots/timeline.png)

A task's full timeline: a row per member with their runs and time worked, an arrow for each hand-off, the time spent waiting for you, at a usage limit and while the machine was busy hatched (here Bo waits for the machine, then moves from Claude Code to Codex), zoom, and every run listed below.

| | |
|---|---|
| ![The Watch tab](screenshots/watch.png) | ![The Team tab](screenshots/team.png) |
| The Watch tab: every task on every board and machine, sorted by how much it needs you. A task that needs you (with Unblock ↗), one paused at a usage limit, the agents working now, a task waiting for a busy member, Review, and what finished today | The Team tab: each team's last 8 hours as a Gantt chart, a row per member and a bar per run, colored by task, so one task moves down the rows as it is handed on. The time waited for you and at a usage limit is hatched, and Bo is marked because a task waits for him while Tess is idle |

![The watchdog on a board](screenshots/watchdog.png)

The watchdog: Wes, the board's Watchdog, asks you a question. His pill in the header turns red, the question shows on the card it is about, and a toast rings once. On the Review card he shows what the task waits for outside the team. Click the pill to see his session, and use its switch to turn him on or off for the board.

## Install

1. Copy the `mods/board/` folder into `~/.config/herdr-app/mods/`.
2. Open the board:
   - as a window: `herdr-app do mod.open --name board`, or
   - as a tab in a space: `herdr-app do tab.new --name Board --space <space id> --mod board --props '{"space":"<space id>"}'`.
3. The first time a board opens, it installs a small engine on this Mac, and on every Mac that Herdr is connected to. The engine starts the agents. A new engine comes with a "Starter" team: a Planner, a Builder and a Reviewer. Edit them, or make your own teams in "Edit teams…" in the board's menu.

A Board tab has no program, so Herdr's tab bar shows no icon for it. To show the Kelpie dog (`mods/board/kelpie-head.png`), duplicate the tab bar mod (`herdr-app do mod.clone --name sheet-tabs --as my-sheet-tabs`) and use it in your own layout (`herdr-app do layout.clone --name main --as my-main`, then set the tabs block's `content.mod` to `my-sheet-tabs`). In the copy, change both lines that read `const program = lead?.program;` to:

```js
const program = lead?.program ?? (lead?.mod === "board" ? { icon: "mods/board/kelpie-head.png", tint: false } : null);
```

A status bar can show the board in your own layout. Its left side counts the tasks on every board (needs you, working, paused, waiting, in review, done today), and a click opens the Watch list. Its right side shows each machine: a graph of the last hour of load per core, the load now, memory pressure, browser slots in use, and whether new starts are paused or a program is at its usage limit. A click on a machine opens its Machine settings. A mod cannot add itself to a layout, so add this block yourself, for example as the last child of the `work` column in a clone of `main`:

```json
{ "id": "board-status", "type": "block", "size": { "px": 26 }, "content": { "mod": "board", "props": { "view": "status" } } }
```

You need macOS, Node, git and a coding agent's command-line program on each Mac that runs agents.

It runs on Linux too, with a systemd user instance and `secret-tool` for secrets: see [LINUX.md](LINUX.md).

## What it installs and does

Read this before you install it:

- **A background service on each Mac.** It installs a launchd user agent, `dev.herdr.board`, which runs `mods/board/engine/engine.mjs` with Node. The service keeps the board working while Herdr is closed. Its files are in `~/.config/herdr-app/board` on this Mac and in `~/.herdr/board` on other Macs.
- **Agents and commands, here and on other machines.** It starts the members' agents on every Mac that Herdr is connected to, through herdr-core. It also runs `git`, `gh` (to show each task's pull requests), `hc`, `security`, `launchctl` and `ps` there.
- **Git worktrees and branches.** Each task gets its own worktree, under `~/.herdr/worktrees/<repo>/`, on a branch named `board/…`. It never deletes a worktree that has changes.
- **Secrets in the macOS Keychain.** A member's secrets are kept in the Keychain of its machine, under the service `herdr-board`. Agents get them as environment variables. The values never go into the board's files.
- **Chrome cleanup.** After an agent writes its result, the engine closes the Chrome that agent started, and only that one. Idle agent sessions are closed once their task has sat in Review or Done for 30 minutes (a Machine setting; 0 = never). A member's earlier session on a task closes as soon as that member finishes a later run, so only the newest one stays to ask.
- **A fallback program at a usage limit.** A member can fall back to another program (for example Claude Code to Codex) when the first one hits its usage limit. The engine reads the stopped session's screen, worktree state and transcript tail into a handover file in the task folder, ends that session and starts the member on the fallback.
- **Lower priority and a limit on heavy jobs.** Agents run under `nice -n 10`. Browser and e2e suites run through the bundled `board-heavy` script, one at a time per machine by default. While a machine is short of memory or far over its cores, the board starts no new agents there.
- **The `herdr-board` skill for any agent.** It installs the skill in `~/.agents/skills/herdr-board/` on each Mac, where Codex and other agents look, and links Claude's `~/.claude/skills/herdr-board` to it. Agents outside the board use it to add or check tasks.
- **No network calls of its own.** The board itself only talks to your machines. The agents it starts use their own network as usual.

## Using it

- Add a task with "+ Task", give it a member, and drag it into In progress. That member starts. Members hand the task on until one reports it done, and it lands in Review.
- **Pick up** (in the menu) lets members with room take To do tasks by themselves.
- **Depends on** (in a task's form) picks other tasks of the same board. The task starts, by hand, by a hand-off or by Pick up, only when every one is in Review or Done; until then its card says what it waits for, and it starts by itself once they are.
- **Tasks at once** (in Teams) sets how many tasks a member works on at the same time. It counts per board.
- **Unblock in tab ↗** (on a card that needs you, and in its task dialog) opens a tab with Claude in the space of the task's own worktree (a new one if none is open), or in the task's space for a task without a worktree. It writes `UNBLOCK.md` into the task folder first: why the task needs you, the waiting question, the description, the team, every run and hand-off, and the notes to read. The session talks it through with you and acts on the board only after you agree.
- **Pull requests** in a task's dialog lists every GitHub PR its agents linked (in the description, the hand-offs or the results), with its title and whether it is a draft, open, merged or closed. A click opens it. It needs `gh` signed in on the Mac with the app.
- **Board watch** and **Board team** (in Herdr's command palette, or "+ Tab: Watch list" and "+ Tab: Team roster" at the bottom of the board's menu) open a tab in the space you are in. Both cover every board on every machine. Watch lists the tasks that need you, are paused, run, wait for a member, are in Review or finished today. Team shows each team's runs over the last 8 hours, 24 hours, 3 days or 7 days; hover a bar to light up its task's other runs, click it to open the task. Under the chart, an incident log lists the times a task did not move on and why (it waited for you, the machine was busy, another member was busy, dependencies, a usage limit, a stall, a full context compacted), with the total time lost per reason.
- **Setup and notes…** sets a command for each new worktree, for example `npm ci`. It also holds notes for every agent's brief, and your standing answers to questions that agents ask often.

### Review loops

The most common way a team wastes runs is a Builder and a Reviewer that send a task back and forth. The board stops a task after 6 hand-offs in a row between the same two members, but a good Reviewer brief stops the loop earlier. What helped on a busy team:

- Rank the findings. Only blockers go back to the Builder: a real bug, a failing check, or a missing part of the task. Everything else goes into the review for the person. The Starter team's Reviewer does this.
- Judge tools by the real code. A codemod, a guard test or a script is a blocker when it does something wrong on code that exists, or writes broken output without an error. A case that the Reviewer builds by hand, and that the code does not contain, is a note. A tool that refuses an input with a clear error is correct.
- Do not block on flaky tests. A test that fails locally, but passes alone and in CI, is a note.
- Approve merge-only rounds. When the Builder only merged the main branch, the Reviewer checks the merge and the checks, and approves.
- End the loop after the person decides. After the person settles a question, the next review checks that the decision is in place and that the checks pass. New findings go to the person as notes, not into another round.

You set these in Teams: each member's brief is yours to edit. The Starter team only applies to a new install.

### The watchdog

A team can have one member with the role "Watchdog" (add one under WATCHDOG in Teams). It never works on a task. For each board that turns it on, the engine keeps one long session of it in the background. The engine sends it what happens on the board: a task that stops for you, a loop pause, a run that ended without a result, the run limit, and changes to a pull request in Review. It unblocks what its brief lets it decide, for example with a note and a restart, and asks you about the rest. Its brief decides what it may do, including merges. The only thing the engine blocks is typing into a member's terminal.

- The pill in the board's header shows its state: off, watching, working or needs you. A click opens its session as a peek, where you can talk to it. The switch turns it on or off for that board.
- When it needs you, it tells the board (`watch-ask`): the pill turns red, the question goes on the task's card, and a toast rings once. Board events wait until you answer in its session.
- When a task waits for something outside the team, such as a review, it parks the task in Backlog and marks the card ("Waits for … · Wes watches"). With a pull request link, the engine tells it when that pull request merges or closes.
- It runs on Claude Code or Codex. It keeps its own notes, which a new session reads first. Removing the board ends the session and deletes its folder.

`mods/board/engine/README.md` has the details.

`mods/board/README.md` describes how it is built, and `RECIPE.md` describes how to build it from scratch.

## Agent programs

A member can run any program in Herdr's programs table that has a `run` command (`programs.json`). The board adds `--model` when the member names a model, and passes the first message as the last argument. Claude Code and Codex are the programs that are tested, and they get the extra flags below.

A member runs `claude` or `codex`. Both get the task folder as a second writable folder (`--add-dir`). Codex members also run with `--sandbox workspace-write --ask-for-approval never` and network on inside the sandbox, because Codex otherwise starts read-only and refuses the task folder. A member's own "Extra arguments" that set a sandbox or approval policy win.

Codex asks once per repository whether to trust it; the answer covers all later worktrees of that repository. For Codex agents to use MCP tools (a browser, CI) without stopping, give those servers `default_tools_approval_mode = "approve"` in `~/.codex/config.toml`.

## Heavy jobs

Browser and e2e suites can overload a machine. The board guards it in three ways:

- **Low priority.** Every agent and everything it starts runs under `nice -n 10`, so the machine keeps answering ssh and the network.
- **Browser slots.** Agents run suites through `"$BOARD_HEAVY"` (the board's `board-heavy`), which waits for one of the machine's slots (default 1) and runs the suite at low priority. Each board's "Browsers per test run" (`$BOARD_WORKERS`, default 4) caps how many browsers one run opens; it is not how many agents work at once (that is each member's "Tasks at once").
- **The load gate.** Under memory pressure, or a load over 1.5 × the cores, the board starts nothing new on that machine until it calms down. Running work goes on, and the header says "busy".

**Machine settings…** in the board's menu shows one machine's last hour (load per core, memory pressure and swap, with the gate's limits and the times it was closed), the gate and the browser slots right now, and its settings: Autopilot, Tabs, agent priority, the run limit, browser slots, and the load, memory and swap gates. "Browsers per test run" stays per board in "Setup and notes…".

## License

MIT, see [LICENSE](LICENSE).

## The name

Kelpie is named after the Australian working dog that herds a large flock on its own with few commands. The breed is named after the kelpie of Scottish folklore, a spirit that changes its shape. Inside Herdr, the panel is still called Board.
