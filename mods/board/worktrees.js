// Task worktrees, removed by the screen on the task's machine. The engine's
// remove and board-remove keep them; the Boards window's Remove and the task
// dialog's Delete take them along. Their branches stay.
import { exec, run, spaces } from "herdr";

async function git(machine, cwd, args) {
  const r = await exec("git", args, { cwd, on: machine, timeout: 120000 });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
}
// A machine's core runs at most 16 commands at once and refuses more ("16
// execs are running already"). Work through many items a few at a time.
export const AT_ONCE = 6;
export async function inTurns(items, fn, n = AT_ONCE) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
// Each task worktree that is still on disk: { path, repo, branch, dirty }.
// A check that cannot run is an error, never "not on disk": the caller would
// then leave that worktree behind.
export async function worktreesOf(machine, mine) {
  const found = await inTurns(mine, async (t) => {
    const wt = t.worktree;
    if (!wt?.path) return null;
    let here;
    try { here = (await exec("test", ["-d", wt.path], { on: machine })).code === 0; }
    catch (e) { throw new Error(`Could not check the worktree ${wt.path}: ${e?.message ?? e}`); }
    if (!here) return null;
    let dirty = false;
    try { dirty = (await git(machine, wt.path, ["--no-optional-locks", "status", "--porcelain"])).out !== ""; } catch {}
    return { path: wt.path, repo: wt.repo ?? null, branch: wt.branch ?? null, dirty };
  });
  return found.filter(Boolean);
}

// The fast way: rename the worktree aside (instant on one disk), let git forget
// it, and delete the files in a detached process that outlives this exec.
// A worktree with node_modules takes seconds to delete; the rename does not.
// Exit 10: it could not be moved aside, so nothing changed.
const FAST = `
P=$1; R=$2
[ -d "$P" ] || exit 0
[ -n "$R" ] && [ -d "$R" ] || R=$(git -C "$P" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
git -C "$R" worktree unlock "$P" >/dev/null 2>&1
T="$(dirname "$P")/.board-trash-$(basename "$P")-$$"
mv "$P" "$T" 2>/dev/null || exit 10
git -C "$R" worktree prune >/dev/null 2>&1
if command -v perl >/dev/null 2>&1; then
  perl -e 'use POSIX qw(setsid); exit if fork; setsid(); exit if fork; open STDIN,"</dev/null"; open STDOUT,">/dev/null"; open STDERR,">&STDOUT"; exec("rm","-rf",$ARGV[0])' "$T"
else
  rm -rf "$T"
fi
`;

// Removes one worktree, changes and locks included. Returns an error or null.
export async function dropWorktree(machine, wt) {
  try {
    const r = await exec("sh", ["-c", FAST, "sh", wt.path, wt.repo ?? ""], { on: machine, timeout: 120000 });
    if (r.code === 0) return null;
  } catch {}
  // The slow way, when it could not be moved aside.
  let last = null;
  for (const cwd of [wt.repo, wt.path].filter(Boolean)) {
    let r;
    try { r = await git(machine, cwd, ["worktree", "remove", "-f", "-f", wt.path]); } catch (e) { last = String(e?.message ?? e); continue; }
    if (r.ok || /is not a working tree|does not exist/.test(r.err)) return null;
    last = r.err || "git worktree remove failed.";
  }
  return last;
}
// Closes the spaces whose folder is inside one of these worktrees
// ("Unblock in tab" makes them).
export function closeSpacesIn(machine, wts) {
  const inside = (f) => wts.some((w) => f === w.path || String(f ?? "").startsWith(w.path + "/"));
  for (const s of spaces().filter((s) => (s.machine ?? null) === machine && inside(s.folder))) run("space.close", { id: s.id, confirmed: true });
}
