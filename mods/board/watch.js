// The Watch list: every task on every board and machine that an agent works on
// or that waits for someone, sorted by how much it needs the person, not by
// column. Needs you first, then paused runs (usage limit, a browser slot),
// running agents, tasks waiting for a member, Review, and today's Done.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, closeOverlay, openOverlay, run, panes as panesNow } from "herdr";
import { MOD, spaces, tasks, activeRun, liveStatus, runLimit, member, ctxOfTask, boardById, busyOn, depsLine, served, unblockInTab, knownNow, programs } from "./state.js";
import { tiny, memberChip, programIcon, statusGlyph, STATUS_WORDS, section, titleRow, closeButton, dot } from "./ui.js";
import { noteOf, plain, clip } from "./note.js";
import { limitLine } from "./limit.js";

const DAY = 86400000;
const startOfToday = (now = Date.now()) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };

// The Watch list and the Team roster open as tabs in the shown space, from the
// command palette ("Board watch", "Board team") or the board's settings menu.
export const openWatch = (which = "Watch") => run("tab.new", which === "Team"
  ? { name: "Team", mod: MOD, props: { view: "roster" } }
  : { name: "Watch", mod: MOD, props: { view: "watch" } });

// The pane header shows the mod's name ("board") for a pane with no name. These
// views cover every board on every machine, so they name their panes so: each
// unnamed board pane in a tab called `tab` gets `name`. A view cannot ask which
// pane it is in; the tab's name tells (the palette and the menu set it).
export function namePanes(tab, name) {
  const tabs = new Map();
  for (const s of spaces()) for (const t of s.tabs ?? []) tabs.set(t.id, t.name);
  for (const p of panesNow()) {
    if (p.mod === MOD && !p.name && tabs.get(p.tab) === tab) run("pane.rename", { pane: p.pane, name });
  }
}

const DONE_SHOWN = 8;

const since = (ms) => {
  if (!ms) return "";
  const d = (Date.now() - ms) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min`;
  if (d < DAY / 1000) { const m = Math.floor((d % 3600) / 60); return `${Math.floor(d / 3600)} h${m ? ` ${m} min` : ""}`; }
  return `${Math.round(d / 86400)} d`;
};
const base = (p) => (p ? p.split("/").filter(Boolean).pop() : null);

// The group a task belongs in, or null when there is nothing to watch.
export function groupOf(t, status, now = Date.now()) {
  const r = activeRun(t);
  if (t.attention || status === "blocked") return "needs";
  if (r && (status === "limited" || t.slotWait)) return "paused";
  if (r) return "working";
  if (t.column === "doing") return "queued";
  if (t.column === "review") return "review";
  if (t.column === "done" && (t.doneAt ?? t.updated ?? 0) >= startOfToday(now)) return "done";
  return null;
}

const GROUPS = [
  { id: "needs", name: "Needs you", sort: (a, b) => (a.updated ?? 0) - (b.updated ?? 0) },
  { id: "paused", name: "Paused", sort: (a, b) => (a.updated ?? 0) - (b.updated ?? 0) },
  { id: "working", name: "Working", sort: (a, b) => (activeRun(a)?.started ?? 0) - (activeRun(b)?.started ?? 0) },
  { id: "queued", name: "Waiting for a member", sort: (a, b) => (a.updated ?? 0) - (b.updated ?? 0) },
  { id: "review", name: "Review", sort: (a, b) => (b.updated ?? 0) - (a.updated ?? 0) },
  { id: "done", name: "Done today", sort: (a, b) => (b.doneAt ?? b.updated ?? 0) - (a.doneAt ?? a.updated ?? 0) },
];

export class WatchView extends View {
  init(_props, cx) {
    this.errors = {}; // task id -> last Unblock error
    cx.spawn(async (cx) => { await programs(); cx.notify(); });
    // The engines' changes redraw the list; this keeps the "for 12 min" times moving.
    cx.timer.every(30000, (cx) => cx.notify());
    cx.timer.every(2000, () => namePanes("Watch", "All boards · Watch"));
  }

  unblock(t, cx) {
    delete this.errors[t.id];
    cx.spawn(async (cx) => {
      try { await unblockInTab(t); } catch (e) { this.errors[t.id] = String(e?.message ?? e); }
      cx.notify();
    });
  }

  openTask(id) {
    openOverlay({ mod: MOD, kind: "dialog", width: 700, height: 740, props: { view: "task", id } });
  }

  // Where the task is: its board's folder name, and the machine when it is not this one.
  whereOf(t) {
    const b = boardById(t.machine ?? null, t.board);
    const name = base(b?.folder ?? t.folder) ?? "board";
    return t.machine ? `${name} · ${t.machine}` : name;
  }

  // The line under the title: why the task is in its group.
  why(t, group, status, m, prog) {
    const r = activeRun(t);
    if (t.attention) { const n = noteOf(t); return { text: `${n.head ?? "Needs you"}: ${clip(plain(n.body), 140)}`, color: "blocked" }; }
    if (status === "blocked") return { text: `${m?.name ?? "The agent"} asks a question in its terminal`, color: "blocked" };
    if (t.watch?.waiting) return { text: `Waits for ${t.watch.waiting.text} · the watchdog watches`, color: "muted" };
    if (status === "limited") return { text: limitLine(runLimit(r), m?.name, prog?.name), color: "muted" };
    if (group === "paused" && t.slotWait) return { text: t.slotWait, color: "dim" };
    if (group === "queued") {
      const deps = depsLine(t);
      if (deps) return { text: deps, color: "dim" };
      if (t.wait) return { text: t.wait, color: "dim" };
      const on = m ? busyOn(m.id, t) : [];
      return { text: on.length ? `Waits for ${m.name}, who works on "${on[0].title}"` : `Waits for ${m?.name ?? "the next member"}`, color: "dim" };
    }
    if (t.warn) return { text: t.warn, color: "dim" };
    return null;
  }

  row(t, group) {
    const tm = theme();
    const r = activeRun(t);
    const status = r ? liveStatus(t) : null;
    const ctx = ctxOfTask(t);
    const m = member(r?.member ?? t.assignee, ctx);
    const prog = knownNow(t.machine ?? null).find((p) => p.key === (r?.program ?? m?.program)) ?? knownNow().find((p) => p.key === (r?.program ?? m?.program));
    const why = this.why(t, group, status, m, prog);
    const err = this.errors[t.id];
    const time = group === "working" || group === "paused" ? since(r?.started) : group === "done" ? `${since(t.doneAt ?? t.updated)} ago` : group === "review" ? `${since(t.updated)} ago` : since(t.updated);
    const glyph = group === "needs" ? statusGlyph("blocked", 9)
      : status ? statusGlyph(status, 9)
      : group === "done" ? statusGlyph("done", 9)
      : group === "review" ? dot(tm.accent, 9)
      : statusGlyph("idle", 9);
    return h_flex().id(`w-${t.machine ?? ""}-${t.id}`).w_full().items_start().gap(10).px(10).py(8).rounded(8).cursor_pointer()
      .bg(tm.surface).border_1().border_color(group === "needs" ? tm.blocked : tm.border)
      .hover((s) => s.border_color(tm.accent))
      .on_click(() => this.openTask(t.id))
      .child(div().pt(4).w(10).flex_none().flex().justify_center().child(glyph))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(h_flex().items_center().gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(tm.foreground).child(t.title || "Untitled"))
          .when(Boolean(status) && group === "working", (el) => el.child(div().flex_none().text_size(10.5).text_color(tm.dim).child(STATUS_WORDS[status] ?? status)))
          .when(Boolean(r) && !status, (el) => el.child(div().flex_none().text_size(10.5).text_color(tm.dim).child("no status yet")))
          .child(div().flex_none().text_size(10.5).text_color(tm.dim).child(time)))
        .child(h_flex().items_center().gap(6).text_size(10.5).text_color(tm.dim)
          .child(memberChip(m, { short: true }))
          .when(Boolean(prog), (el) => el.child(programIcon(prog, 11)))
          .child(div().child("·"))
          .child(div().min_w(0).truncate().child(this.whereOf(t)))
          .when(Boolean(t.worktree?.branch), (el) => el.child(div().min_w(0).truncate().child(`⎇ ${t.worktree.branch}`))))
        .when(Boolean(why), (el) => el.child(div().text_size(11).text_color(tm[why.color] ?? tm.dim).child(why.text)))
        .when(Boolean(err), (el) => el.child(div().text_size(11).text_color(tm.blocked).child(err))))
      .child(h_flex().flex_none().items_center().gap(6).pt(1)
        .when(Boolean(t.attention), (el) => el.child(tiny(`w-unblock-${t.id}`, "Unblock ↗", (_e, cx) => this.unblock(t, cx))))
        .when(Boolean(r?.terminal && status), (el) => el.child(tiny(`w-peek-${t.id}`, "Peek", () => run("terminal.peek", { terminal: r.terminal })))));
  }

  render(_cx) {
    const tm = theme();
    const overlay = props()?.overlay;
    const buckets = watchBuckets();
    const doneAll = buckets.done.length;
    buckets.done = buckets.done.slice(0, DONE_SHOWN);
    const count = (id) => buckets[id].length;
    const machines = served().length;
    const empty = GROUPS.every((g) => !count(g.id));
    return v_flex().id("watch-root").size_full().p(16).bg(overlay ? tm.popover : tm.canvas).text_color(tm.foreground)
      .child(titleRow("Watch", overlay ? closeButton("watch-close", () => closeOverlay(overlay)) : null))
      .child(h_flex().pt(4).pb(2).gap(12).items_center().text_size(11.5).text_color(tm.dim)
        .when(count("needs") > 0, (el) => el.child(h_flex().items_center().gap(5).text_color(tm.blocked).child(dot(tm.blocked, 8)).child(`${count("needs")} need${count("needs") === 1 ? "s" : ""} you`)))
        .when(count("working") > 0, (el) => el.child(h_flex().items_center().gap(5).text_color(tm.working).child(statusGlyph("working", 10)).child(`${count("working")} working`)))
        .when(count("paused") > 0, (el) => el.child(h_flex().items_center().gap(5).child(statusGlyph("limited", 8)).child(`${count("paused")} paused`)))
        .child(div().child(`${machines} machine${machines === 1 ? "" : "s"}`)))
      .child(v_flex().id("watch-scroll").flex_1().min_h(0).overflow_y_scrollbar().pr(4)
        .when(empty, (el) => el.child(div().pt(30).text_center().text_size(12).text_color(tm.dim).child("No agent works on a task, and nothing waits for you.")))
        .children(GROUPS.filter((g) => count(g.id)).map((g) => v_flex().gap(6)
          .child(section(g.name, div().text_size(10.5).text_color(tm.dim).child(g.id === "done" && doneAll > count("done") ? `${count("done")} of ${doneAll}` : String(count(g.id)))))
          .children(buckets[g.id].map((t) => this.row(t, g.id))))));
  }
}

// Every board's tasks in their Watch groups, each group sorted.
export function watchBuckets(now = Date.now()) {
  const buckets = Object.fromEntries(GROUPS.map((g) => [g.id, []]));
  for (const t of tasks()) {
    const g = groupOf(t, activeRun(t) ? liveStatus(t) : null, now);
    if (g) buckets[g].push(t);

  }
  for (const g of GROUPS) buckets[g.id].sort(g.sort);
  return buckets;
}

