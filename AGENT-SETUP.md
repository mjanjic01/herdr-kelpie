# Set up Kelpie: a guide for the person's agent

You are a coding agent, such as Claude Code or Codex. The person asked you to
set up Kelpie for them. Kelpie is a kanban board in the Herdr app. Teams of
coding agents plan, build, review and test its tasks.

Do the steps below in order. Before each step, tell the person in one or two
sentences what it does. Ask the person before each step that says "Ask". If a
check fails, stop and explain. Never read, print or copy a secret value.

The board's files on this Mac are in `~/.config/herdr-app/board`. This guide
calls that folder the board home. On Linux, also read `LINUX.md` in this
repository.

## 1. Check this machine

Run these commands and keep the results:

```sh
herdr-app --version
hc --version
"$SHELL" -lic 'command -v node; node --version'
git --version
claude --version
codex --version
gh auth status
```

The board finds Node through the login shell, so check it there, as above.

- If `herdr-app` or `hc` is missing, stop. Tell the person to install Herdr
  from https://herdr.dev and to open it once.
- If the login shell finds no `node`, stop. The board's engine runs on Node.
- If both `claude` and `codex` are missing, stop. The team needs at least one
  of them.
- If `gh` is missing or not signed in, go on. Tell the person that cards then
  show no pull requests.

Run `herdr-app status`. If it reports that Herdr is not running, ask the
person to open the Herdr app, then run it again.

## 2. Tell the person what Kelpie installs (Ask)

Tell the person these facts before you install anything:

- A background service, `dev.herdr.board`, runs the board's engine with Node.
  It keeps the board working while Herdr is closed.
- The engine starts coding agents in the person's repositories, in the
  background. It runs `git`, `gh`, `hc` and a few system commands.
- Each task gets its own git worktree, under `~/.herdr/worktrees/`, on a
  branch named `board/…`. The branch starts from the default branch of the
  repository's `origin`, not from the branch that is checked out. Local
  changes that are not pushed are not in it.
- The engine runs `git fetch` and `git ls-remote` against `origin`, and `gh`
  for pull requests. Apart from git and `gh`, it makes no network calls of
  its own.
- Claude Code members run in Claude Code's default permission mode. Codex
  members run with `--sandbox workspace-write --ask-for-approval never`, with
  network on inside the sandbox.
- The engine marks the board's tasks folder as trusted in `~/.claude.json`.
- A member's secrets go to the macOS Keychain. Agents get them as environment
  variables.
- The engine installs the `herdr-board` skill in
  `~/.agents/skills/herdr-board`, and links `~/.claude/skills/herdr-board` to
  it. Other agents use it to add tasks.

Ask: "Install Kelpie?" Stop here on a no.

## 3. Install the mod

1. If `~/.config/herdr-app/mods/board` exists, ask the person before you
   replace it. If the answer is no, stop. If it is yes, move the old folder
   to a backup name first, so that the copy does not land inside it.
2. Clone the repository into a new temporary folder:
   `git clone --depth 1 https://github.com/mjanjic01/herdr-kelpie.git <tmp>`.
3. Copy `<tmp>/mods/board` to `~/.config/herdr-app/mods/board`.
4. Run `herdr-app check ~/.config/herdr-app/mods/board`. It must pass. If it
   fails, show the person the error and stop.

## 4. Choose the repository (Ask)

Ask the person which repository the first board is for. Run
`git -C <path> rev-parse --show-toplevel`. From here on, use the path that it
prints as `<repo>`. Use it even when it differs from what the person typed. A link, or
a folder inside the repository, gives a different path. The board belongs to
the top folder.

Tell the person that tasks start from `origin`'s default branch (see step 2).
If their work is on another branch, they can say so in each task.

## 5. Open the board in a space

1. Make a space for the repository:
   `herdr-app do space.new '{"folder": "<repo>"}'`. Keep the `space` id it
   prints.
2. Open the board in that space:
   `herdr-app do tab.new '{"space": "<space>", "name": "Board", "mod": "board", "props": {"space": "<space>"}}'`.
3. The first open installs the engine. Then the open board saves its board
   record. Wait until `<board home>/state.json` has an entry in `boards` whose
   `folder` is `<repo>`. Check every 5 seconds, for at most 3 minutes.
4. If it does not come, read the last 40 lines of `<board home>/engine.log`
   and `<board home>/engine.err`. On a Mac, run
   `launchctl list | grep dev.herdr.board`. Tell the person what you found.

Agents start only while a space shows the board. Tell the person to keep
that space open.

## 6. Set up the team (Ask)

A new engine has one team, "Starter" (id `starter`). A new board uses it.

| Member | Role | Hands off to | Does |
|---|---|---|---|
| Ana | Planner | Bo | Explores and writes `PLAN.md`. Changes no project files. |
| Bo | Builder | Cy | Makes the change, runs the checks, commits on the task's branch. |
| Cy | Reviewer | Bo | Reviews the change. Sends it back to Bo or finishes the task. |

All three use Claude Code, one task at a time. Read the team from `teams` in
`<board home>/state.json`. Show it to the person.

Tell the person how permissions work. In its default mode, Claude Code asks
before it edits a file or runs a command. Agents run in the background, so
each question shows on the card as "needs you" or "waiting". The person
answers it with Peek. Claude Code also asks once whether to trust each new
task worktree.

Ask the person:

- Which program each member uses: `claude` or `codex`. Use only programs that
  step 1 found.
- Whether a member uses a specific model. Leave `model` empty for the
  program's default.
- How many tasks each member can work on at once (`capacity`, default 1).
- Whether Claude Code members get fewer questions. One choice is
  `--permission-mode acceptEdits` in the member's `args`. The agent then edits
  files without asking, and it still asks before commands. Add nothing that
  the person did not choose.

To change the team, write a request (step 9 shows how) with the whole member
list. The person can change the team on screen meanwhile, so read
`state.json` again just before you write. Copy each member from it and
change only the fields the person chose:

```json
{"op": "team-set-members", "team": "starter", "members": [ ... ], "from": "the setup agent"}
```

Read the answer. Tell the person about any `warnings` in it.

If a member uses Codex and its MCP tool calls are refused, read "Agent
programs" in the Kelpie README.

## 7. Set up the board (Ask)

Look at the repository and propose:

- A setup command. Each new task worktree runs it before its agent starts.
  For example: `npm ci` for a `package-lock.json`, `pnpm install` for a
  `pnpm-lock.yaml`, `bundle install` for a `Gemfile`. If the project needs no
  install, propose none.
- Notes that every agent on this board reads: how to run the tests, where
  the code lives, rules the person wants kept.

The board already has notes: `settings.envNotes` of its entry in `boards` in
`<board home>/state.json`. Show them to the person. They name tools, such as
`agent-browser`, that are possibly not on this machine. Offer to remove the lines about
tools that are missing. Keep the other lines, and add the new notes below
them. A `board-set` replaces the whole text.

Ask the person to accept or change the command and the notes. Read
`state.json` again just before you write. Then write:

```json
{"op": "board-set", "folder": "<repo>", "settings": {"setup": "npm ci", "envNotes": "<notes>"}, "from": "the setup agent"}
```

## 8. The first task (Ask)

Ask the person for a small, real task in the repository. If they have none,
propose one that is safe and quick to check. Here is an example task: "Write
TESTING.md about the tests."

Create it with Ana as assignee, in In progress, so that she starts at once:

```json
{"title": "<title>", "description": "<what to do, and how to know it is done>", "folder": "<repo>", "assignee": "Ana", "column": "doing", "from": "the setup agent"}
```

Read the answer:

- `started: true` means that Ana started. Go to step 10.
- A `warning` that no space shows the board means that the task went to To
  do. Make sure that the space from step 5 is open. If it is not, do step 5
  again. Then move the task back with
  `{"op": "move", "id": "<id>", "column": "doing"}`.
- A `warning` that Autopilot is off means that nobody started. Tell the
  person to press Start on the card.
- An `error` in `failed/`, for example a program that is not installed: tell
  the person, fix the cause with them, and write the request again.

## 9. How to write a request

Every request is one JSON object in one file in `<board home>/inbox/`:

1. Write the JSON to a file whose name starts with a dot, for example
   `.setup.tmp`.
2. Rename it to a unique name that ends in `.json`, for example
   `setup-<timestamp>.json`.
3. Wait for the answer in `inbox/done/<name>.json` or
   `inbox/failed/<name>.json`. It comes within a few seconds.

If the answer is in `failed/`, read its `error`, fix the request and write it
again. The full request guide is `<board home>/engine/README.md`.

## 10. Show the person how to watch

While Ana works, explain these things to the person:

- The card shows who works on the task and what their agent does now.
- When an agent asks a question or a permission, its card says so. The
  person clicks the card, then Peek, and answers in the terminal.
- When a card says "needs you", Unblock opens a session that explains why.
- Members hand the task on until one finishes it. It then lands in Review.
- In Herdr's command palette, "Board watch" lists the tasks of every board by
  urgency. "Board team" shows a chart of every run and where the time went.
- The board's settings menu has Teams, Board setup and Machine settings.
  Machine settings holds Autopilot: on means a hand-off starts the next member
  at once.

Read `<board home>/board.json` every minute and tell the person in one line
what changed. Stay until the task is in Review, or until the person tells you
to stop.

## 11. Finish

Tell the person:

- Which repository has a board, and which team works on it.
- Where the files are: the mod in `~/.config/herdr-app/mods/board`, the board
  home (tasks, history, teams), and the task worktrees in
  `~/.herdr/worktrees/`.
- How to add a task later: "+ Task" on the board, or ask any agent. The
  `herdr-board` skill knows how.

### To remove Kelpie (Ask)

Do these steps only at the person's request. The board home holds every task and its
history. Ask before you delete it, and offer to keep a copy.

1. Stop the agents: run `hc ls --json`, and run `hc kill <address>` for each
   terminal with a `board.task` label.
2. Close the Board tabs in Herdr.
3. On a Mac, run `launchctl bootout gui/$(id -u)/dev.herdr.board`. Then
   delete `~/Library/LaunchAgents/dev.herdr.board.plist`. On Linux, see
   `LINUX.md`.
4. Delete `~/.config/herdr-app/mods/board`, the board home, `~/.herdr/run`,
   `~/.agents/skills/herdr-board` and the link `~/.claude/skills/herdr-board`.
5. Ask whether to remove the task worktrees and their `board/…` branches. List
   them with `git -C <repo> worktree list`. Keep each one that has changes the
   person wants.
6. The tasks folder stays trusted in `~/.claude.json`. Tell the person, and
   offer to remove that entry.
