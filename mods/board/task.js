// One task as a dialog: a form for a new or edited task, else its details,
// history, runs and the actions the person takes on it.
import { View, div, svg, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, InputState, TextView, ScrollHandle, Popover } from "gpui-base";
import { theme, spaces, props, closeOverlay, openOverlay, run, exec, settings, notify, window } from "herdr";
import { boardMates, depsOpen, DEP_DONE, depLoops, MOD, unblockInTab, COLUMNS, tasks, task, team, teamWorkers, member, column, activeRun, liveStatus, runStatus, runLimit, updateTask, newTask, removeTask, removeTaskDir, where, launch, restart, endRun, tidy, goTo, paneOf, isLive, leftOver, nudge, reply, place, taskDir, knownNow, programs, ago, uid, attachments, copyIn, attach, detach, filesDir, pickFiles, openFile, removeWorktree, ctxOfTask, boardOfSpace, fileOf, homeNow, attachmentSrc, busyOn } from "./state.js";
import { button, tiny, label, field, fileChip, memberChip, programIcon, statusGlyph, STATUS_WORDS, section, chips, titleRow, closeButton, colorOf, dot } from "./ui.js";
import { MarkdownEditor } from "./mdeditor.js";
import { TextBlocks } from "./textblock.js";
import { limitLine } from "./limit.js";
import { worktreesOf, dropWorktree, closeSpacesIn } from "./worktrees.js";
import { timelineLayout, waitsOf, limitsOf, gapsOf, gapKind, span } from "./timeline.js";

const DROP_HINT = "Drop files onto this dialog to attach them.";

const when = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// A time with its day when it is not today: "14:05", "8.12. 14:05".
const stamp = (ms) => {
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return today ? when(ms) : `${d.getDate()}.${d.getMonth() + 1}. ${when(ms)}`;
};
const NOTE_TAIL = /\s*\(full note: [^)\s]+\)$/;

// Pull requests a task's agents opened: GitHub PR links in its description,
// history and results, with each PR's title and state from `gh` (cached a minute).
const PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
export function prLinks(t) {
  const text = [t?.description ?? "", ...(t?.history ?? []).map((h) => h.text ?? ""),
    ...(t?.runs ?? []).flatMap((r) => [r.result?.summary ?? "", r.blocked ?? "", ...(r.result?.links ?? [])])].join("\n");
  return [...new Set(text.match(PR_LINK) ?? [])];
}
const prInfo = {}; // url -> { number, title, state, isDraft, at } or { error, at }
async function loadPrs(urls) {
  let changed = false;
  for (const url of urls) {
    if (prInfo[url] && Date.now() - prInfo[url].at < 60000) continue;
    try {
      const r = await exec("gh", ["pr", "view", url, "--json", "number,title,state,isDraft"]);
      prInfo[url] = r.code === 0 ? { ...JSON.parse(r.stdout), at: Date.now() } : { error: (r.stderr || "gh failed").trim().split("\n")[0], at: Date.now() };
    } catch (e) { prInfo[url] = { error: String(e?.message ?? e), at: Date.now() }; }
    changed = true;
  }
  return changed;
}

export class TaskView extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.ftList = ScrollHandle.new(); // the full view's run list
    this.id = p.id ?? null;
    // The PRs' details: first from a timer (a spawn straight from a dialog's init
    // never finishes), then every minute.
    const prs = (cx) => cx.spawn(async (cx) => {
      if (this.prsLoading) return;
      this.prsLoading = true;
      try { if (await loadPrs(prLinks(task(this.id)))) cx.notify(); } catch {}
      this.prsLoading = false;
    });
    cx.timer.after(60, prs);
    cx.timer.every(60000, prs);
    // A running run's bar ends "now": redraw it every 30 s while one runs and
    // the window shows (engine changes redraw at once anyway).
    cx.timer.every(30000, (cx) => {
      const t = this.id ? task(this.id) : null;
      if (window()?.visible !== false && (t?.runs ?? []).some((r) => !r.ended)) cx.notify();
    });
    // The Files icon shows once the task has a folder (the engine makes it on the first start).
    const dir = (cx) => cx.spawn(async (cx) => {
      const t = this.id ? task(this.id) : null;
      const path = taskDir(t);
      let has = false;
      if (path) { try { has = (await exec("test", ["-d", path], { on: t.machine ?? null })).code === 0; } catch {} }
      if (has !== this.hasDir) { this.hasDir = has; cx.notify(); }
    });
    cx.timer.after(60, dir);
    cx.timer.every(5000, (cx) => { if (!this.hasDir) dir(cx); });
    this.editing = !this.id;
    this.busy = false;
    this.picking = false; // the file picker is open
    this.error = "";
    this.confirmDelete = false;
    this.pick = null; // "assign" | "move" | null
    this.handle = cx.focus_handle();
    this.focusedField = null;
    const t = this.id ? task(this.id) : null;
    this.draft = {
      title: t?.title ?? "", description: t?.description ?? "",
      space: t?.space ?? p.space ?? null, assignee: null, column: t?.column ?? "todo",
    };
    this.draft.assignee = t?.assignee ?? (teamWorkers(this.ctx())[0]?.id ?? null);
    this.draft.dependsOn = [...(t?.dependsOn ?? [])];
    this.depFilter = InputState.new({ placeholder: "Filter this board's tasks" });
    this.depFilter.on("change", (_e, cx) => cx.notify());
    this.depFilter.on("focus", (_e, cx) => { this.focusedField = "depFilter"; cx.notify(); });
    this.depFilter.on("blur", (_e, cx) => { if (this.focusedField === "depFilter") this.focusedField = null; cx.notify(); });
    // A new task has no id until Save; its files go under the id it will get.
    if (!this.id) { this.pendingId = uid("k"); this.draft.attachments = []; }
    this.hint = "";
    this.title = InputState.new({ value: this.draft.title, placeholder: "What needs doing?" });
    this.title.on("change", (_e, cx) => { this.draft.title = this.title.value(); cx.notify(); });
    this.title.on("submit", (_e, cx) => this.save(false, cx));
    this.title.on("focus", (_e, cx) => { this.focusedField = "title"; cx.notify(); });
    this.title.on("blur", (_e, cx) => { if (this.focusedField === "title") this.focusedField = null; cx.notify(); });
    // Every change goes to the draft at once, so Esc or X loses nothing.
    this.desc = new MarkdownEditor({
      id: "desc", value: this.draft.description, height: 240,
      onChange: (md) => { this.draft.description = md; this.hint = ""; },
      onFocus: (cx) => { this.focusedField = "desc"; cx.notify(); },
      onBlur: (cx) => { if (this.focusedField === "desc") this.focusedField = null; cx.notify(); },
      onPasteOther: (cx) => { this.hint = "To attach a screenshot, save it as a file and drop it here."; cx.notify(); },
    });
    this.text = new TextBlocks(); // the note and description: Copy and Source
    this.answer = InputState.new({ placeholder: "Answer the agent, then Enter" });
    this.answer.on("submit", (_e, cx) => this.sendAnswer(cx));
    this.answer.on("focus", (_e, cx) => { this.focusedField = "answer"; cx.notify(); });
    this.answer.on("blur", (_e, cx) => { if (this.focusedField === "answer") this.focusedField = null; cx.notify(); });
    if (this.editing) { this.title.focus(); cx.timer.after(500, () => this.title.focus()); }
    else { this.handle.focus(); }
    cx.spawn(async (cx) => { await programs(); cx.notify(); });
  }

  // The board this task is on (or will be): what team() and member() mean here.
  ctx() {
    const t = this.id ? task(this.id) : null;
    if (t) return ctxOfTask(t);
    const b = boardOfSpace(this.spaceOf());
    return b ? { machine: b.machine, board: b.id } : null;
  }
  spaceOf() {
    const id = (this.id ? task(this.id)?.space : null) ?? this.draft?.space;
    return spaces().find((s) => s.id === id) ?? null;
  }
  machine() {
    const t = this.id ? task(this.id) : null;
    return t ? t.machine ?? null : this.spaceOf()?.machine ?? null;
  }

  // Called by the buttons and Esc, and by Herdr when the dialog goes: once.
  close() {
    if (this.closed) return;
    this.closed = true;
    this.desc?.release();
    this.text.release();
    // Files dropped on a new task that was never saved; after a copy that still runs.
    const machine = this.machine();
    const drop = () => { if (this.pendingId && !task(this.pendingId) && homeNow(machine)) exec("rm", ["-rf", `${homeNow(machine)}/tasks/${this.pendingId}`], { on: machine }).catch(() => {}); };
    if (this.busy && this.work) this.work.then(drop, drop); else drop();
    closeOverlay(props().overlay);
  }

  // The attachments the form shows: the saved task's, else the draft's.
  files() {
    return this.id ? attachments(task(this.id)) : (this.draft.attachments ?? []);
  }

  addFiles(paths, cx) {
    if (!paths?.length) return;
    if (this.busy) { this.hint = "A copy is still running. Attach these files again when it ends."; cx.notify(); return; }
    this.hint = "";
    this.run(cx, () => this.copyFiles(paths));
  }

  async copyFiles(paths) {
    if (this.id) { await attach(this.id, paths); return; }
    const got = await copyIn(this.machine(), this.pendingId, paths, new Set(this.draft.attachments.map((a) => a.name)));
    this.draft.attachments = [...this.draft.attachments, ...got];
  }

  removeFile(name, cx) {
    if (this.id) { this.run(cx, () => detach(this.id, name)); return; }
    this.draft.attachments = this.draft.attachments.filter((a) => a.name !== name);
    exec("rm", ["-f", `${filesDir(this.machine(), this.pendingId)}/${name}`], { on: this.machine() }).catch(() => {});
    cx.notify();
  }

  // The picker can stay open for minutes, so it does not hold busy: drops still work.
  browse(cx) {
    if (this.picking) return;
    this.picking = true; this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      let paths = [];
      try { paths = await pickFiles(); } catch (e) { this.error = String(e?.message ?? e); }
      this.picking = false;
      if (this.closed) return;
      if (paths === null) this.hint = DROP_HINT;
      else if (paths.length) this.addFiles(paths, cx);
      cx.notify();
    });
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.pick) { this.pick = null; cx.notify(); }
      else if (this.busy && this.editing) { /* a copy runs: wait for it */ }
      else if (this.editing && this.id) { this.editing = false; cx.notify(); }
      else this.close();
      cx.stop_propagation();
    }
  }

  save(andStart, cx) {
    const d = this.draft;
    if (this.busy) return; // a copy still runs: its files must be in the task
    if (!d.title.trim()) { this.error = "Give the task a title."; cx.notify(); return; }
    const fields = { title: d.title.trim(), description: d.description, assignee: d.assignee, column: d.column,
      dependsOn: (d.dependsOn ?? []).filter((id) => task(id)) }; // gone ones drop out
    let done;
    if (this.id) done = updateTask(this.id, fields);
    else {
      const sp = this.spaceOf();
      if (!boardOfSpace(sp) || boardOfSpace(sp).taskWorktree) { this.error = "This space has no board to add to."; cx.notify(); return; }
      const made = newTask({ ...fields, id: this.pendingId, attachments: d.attachments ?? [] }, sp);
      this.id = made.id;
      this.pendingId = null;
      done = made.done;
    }
    this.editing = false;
    this.error = "";
    this.desc.setValue(d.description);
    this.run(cx, async () => { await done; this.text.refresh({ desc: task(this.id)?.description ?? "" }); if (andStart) await launch(task(this.id)); });
  }

  // The first Delete: looks for the task's worktree on its machine.
  askDelete(t, cx) {
    this.confirmDelete = true;
    this.wtCheck = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let wts = [];
      let error = null;
      try { wts = await worktreesOf(t.machine ?? null, [t]); } catch (e) { error = String(e?.message ?? e); }
      this.wtCheck = { wts: error ? [] : wts, error };
      cx.notify();
    });
  }

  run(cx, work) {
    if (this.busy) return;
    this.busy = true; this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      const had = this.handle.is_focused();
      this.work = Promise.resolve().then(work);
      try { await this.work; } catch (e) { this.error = String(e?.message ?? e); }
      if (had) this.handle.focus();
      this.busy = false;
      cx.notify();
    });
  }

  sendAnswer(cx) {
    const text = this.answer.value();
    if (!text.trim()) return;
    this.run(cx, async () => { await reply(task(this.id), text); this.answer.set_value(""); this.text.hide("note"); });
  }

  // ---- the form ----

  form(t, cx) {
    const tm = theme();
    const d = this.draft;
    const members = teamWorkers().map((m) => ({ id: m.id, label: `${m.name} · ${m.role}`, color: m.color }));
    const chosen = this.spaceOf();
    const board = boardOfSpace(chosen);
    const files = this.files();
    const text = d.description ?? "";
    return v_flex().size_full()
      .child(titleRow(this.id ? "Edit task" : "New task", closeButton("close", () => this.close(), { disabled: this.busy })))
      .child(v_flex().id("task-form").flex_1().min_h(0).overflow_y_scrollbar().pr(4)
      .child(label("Title"))
      .child(field(this.title, this.focusedField === "title"))
      .child(label("Description"))
      .child(this.desc.render(cx, { focused: this.focusedField === "desc" }))
      .child(div().pt(5).text_size(10.5).text_color(this.hint ? tm.foreground : tm.dim).child(this.hint
        || (!text.trim() ? "What, where, how to know it is done. Markdown; the preview shows it rendered." : "cmd-b, cmd-i, cmd-e, cmd-k format the selection. Drop files here to attach them.")))
      .child(label("Attachments"))
      .child(h_flex().flex_wrap().gap(6).items_end()
        .children(files.map((a, i) => fileChip(`att-${i}`, a, { remove: (_e, cx) => this.removeFile(a.name, cx), src: attachmentSrc(this.machine(), this.id ?? this.pendingId, a) })))
        .child(tiny("attach", this.busy ? "Copying…" : this.picking ? "Choosing…" : "Attach…", (_e, cx) => this.browse(cx), { disabled: this.busy || this.picking })))
      .child(label("Board (the agents work in its folder)"))
      .child(board || t
        ? h_flex().items_center().gap(8).text_size(12).child(div().text_color(tm.foreground).font_medium().child(chosen?.name ?? "")).child(div().min_w(0).truncate().text_size(11).text_color(tm.dim).child(`${this.machine() ? `${this.machine()}:` : ""}${board?.folder ?? t?.folder ?? ""}`))
        : div().text_size(12).text_color(tm.blocked).child("This board's space is closed. Reopen the project to start the task."))
      .child(label("First on it"))
      .child(chips("as", [...members, { id: "", label: "nobody yet" }], d.assignee ?? "", (id, cx) => { d.assignee = id || null; cx.notify(); }))
      .child(label("Column"))
      .child(chips("co", COLUMNS.filter((c) => c.id !== "doing").map((c) => ({ id: c.id, label: c.name })), d.column, (id, cx) => { d.column = id; cx.notify(); }))
      .child(label("Depends on (it starts only when these are in Review or Done)"))
      .child(this.depPicker({ id: this.id ?? this.pendingId, machine: this.machine(), board: t?.board ?? board?.id })))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(tm.blocked).child(this.error)))
      .child(h_flex().pt(14).gap(8).justify_end()
        .child(button("cancel", "Cancel", (_e, cx) => { if (this.id) { this.editing = false; cx.notify(); } else this.close(); }, { disabled: this.busy }))
        .child(button("save", "Save", (_e, cx) => this.save(false, cx), { disabled: this.busy }))
        .when(Boolean(d.assignee), (el) => el.child(button("save-start", `Save & start ${member(d.assignee)?.name ?? ""}`, (_e, cx) => this.save(true, cx), { primary: true, disabled: this.busy }))));
  }

  // The tasks this one waits for: picked from the board's other tasks. One that
  // would make a loop (it waits for this task, maybe through others) is not offered.
  depPicker(self) {
    const tm = theme();
    const d = this.draft;
    const mates = boardMates(self);
    const chosen = (d.dependsOn ?? []).map((id) => mates.find((x) => x.id === id)).filter(Boolean);
    const q = (this.depFilter?.value() ?? "").trim().toLowerCase();
    const offer = mates.filter((x) => !d.dependsOn.includes(x.id) && !depLoops(self.id, x.id) && (!q || x.title.toLowerCase().includes(q))).slice(0, 8);
    const colTag = (x) => div().flex_none().text_size(10.5).text_color(DEP_DONE.has(x.column) ? tm.working : tm.dim).child(column(x.column).name);
    return v_flex().gap(6)
      .child(h_flex().flex_wrap().gap(6)
        .children(chosen.map((x) => h_flex().id(`dep-${x.id}`).gap(6).items_center().px(8).py(3).rounded(6).bg(tm.raised).border_1().border_color(tm.border)
          .child(div().text_size(12).text_color(tm.foreground).child(x.title))
          .child(colTag(x))
          .child(div().id(`dep-x-${x.id}`).px(2).text_size(12).text_color(tm.dim).cursor_pointer().hover((st) => st.text_color(tm.foreground))
            .on_click((_e, cx) => { d.dependsOn = d.dependsOn.filter((i) => i !== x.id); cx.notify(); }).child("✕"))))
        .when(!chosen.length, (el) => el.child(div().text_size(12).text_color(tm.dim).child("None: it can start any time."))))
      .when(mates.length > 0, (el) => el
        .child(div().w(280).child(field(this.depFilter, this.focusedField === "depFilter", { h: 28 })))
        .child(v_flex().gap(1).children(offer.map((x) => h_flex().id(`dep-add-${x.id}`).items_center().gap(8).px(6).py(4).rounded(6).cursor_pointer()
          .hover((st) => st.bg(tm.hover))
          .on_click((_e, cx) => { d.dependsOn = [...d.dependsOn, x.id]; cx.notify(); })
          .child(div().text_size(12).text_color(tm.accent).child("+"))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(tm.foreground).child(x.title))
          .child(colTag(x))))))
      .when(!mates.length, (el) => el.child(div().text_size(11).text_color(tm.dim).child("No other tasks on this board yet.")));
  }

  depList(t) {
    const tm = theme();
    return v_flex().gap(2).children((t.dependsOn ?? []).map((id, i) => {
      const x = task(id);
      const ok = !x || DEP_DONE.has(x.column);
      return h_flex().id(`depl-${i}`).items_center().gap(8).px(6).py(4).rounded(6)
        .when(Boolean(x), (el) => el.cursor_pointer().hover((st) => st.bg(tm.hover))
          // The other task takes this dialog's place: the dialogs do not stack.
          .on_click(() => { openOverlay({ mod: MOD, kind: "dialog", width: 700, height: 740, props: { view: "task", id } }); this.close(); }))
        .child(dot(ok ? tm.working : tm.blocked, 7))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(tm.foreground).child(x?.title ?? "(deleted: counts as done)"))
        .child(div().flex_none().text_size(11).text_color(ok ? tm.working : tm.dim).child(x ? column(x.column).name : ""));
    }));
  }

  // ---- the details ----

  // ---- the timeline ----

  // Each run as a bar from its start to its result, left to right, in its
  // member's color, the time it waited for the person hatched; long waits
  // between runs are cut to a short break. A click on a bar shows that run
  // below: when and how long, its result, its history, and its session.
  timeline(t) {
    const tm = theme();
    const runs = [...(t.runs ?? []), ...this.waitingRuns(t)];
    if (!runs.length) return div().text_size(12).text_color(tm.dim).child("Nobody has worked on it yet.");
    const now = Date.now();
    const zoom = Number(settings()?.zoom) || 1;
    const withWaits = runs.map((r) => ({ ...r, waits: waitsOf(r, t.history), limits: limitsOf(r) }));
    const prog = (r) => knownNow().find((p) => p.key === r.program) ?? null;
    const W = Math.max(240, this.tlWidth ?? 640);
    // Many short runs: too narrow for names, so one thin row per member instead.
    if (runs.length > 12 || (W - 20) / runs.length < 52) return this.compactTimeline(t, runs, withWaits, now, W);
    const l = timelineLayout(withWaits, now, W - 20, { gaps: gapsOf(t.runs ?? [], t.history) });
    const BAR = 36, LANE = 44, PADX = 10, PADY = 10;
    const trackH = l.lanes * LANE - (LANE - BAR) + PADY * 2;
    const gapBands = l.gaps.map((g, i) => this.gapBand(g, i, PADX + g.x, PADY, g.w, trackH - PADY * 2, true));
    const byId = new Map(runs.map((r) => [r.id, r]));
    const sel = byId.get(this.tlSel) ?? activeRun(t) ?? runs.at(-1);
    const shade = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
    const RECT = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const grid = l.ticks.map((k, i) => div().id(`tl-grid-${i}`).absolute().left(PADX + k.x).top(0).w(1).h(trackH).bg(shade(tm.border, "88")));
    const breaks = l.breaks.map((k, i) => div().id(`tl-brk-${i}`).absolute().left(PADX + k.x).top(0).w(k.w).h(trackH).flex().items_center().justify_center()
      .child(div().text_size(10).text_color(tm.dim).child(span(k.ms))));
    const bars = l.bars.map((b) => {
      const r = byId.get(b.id);
      if (r.waiting) return this.waitBar(r, b, { x: PADX + b.x, y: PADY + b.lane * LANE, h: BAR, on: sel?.id === r.id, label: true });
      const m = member(r.member);
      const color = colorOf(tm, m?.color);
      const going = !r.ended;
      const blocked = going && runStatus(r) === "blocked";
      const on = sel?.id === r.id;
      const label = b.w > 92 ? `${m?.name ?? "?"} · ${span(b.end - b.start)}` : b.w > 38 ? (m?.name ?? "?") : "";
      return div().id(`tl-${r.id}`).absolute().left(PADX + b.x).top(PADY + b.lane * LANE).w(b.w).h(BAR).rounded(6).overflow_hidden().cursor_pointer()
        // A solid base under the tint: the grid lines do not show through.
        .bg(tm.background).border_1().border_color(on ? color : blocked ? tm.blocked : shade(color, "55"))
        .child(div().absolute().top(0).left(0).size_full().bg(shade(color, on ? "66" : "33")))
        .tooltip(`${m?.name ?? "?"}${r.program ? ` on ${prog(r)?.name ?? r.program}` : ""} · ${stamp(b.start)} to ${going ? "now" : when(b.end)} · ${span(b.end - b.start)}${b.waits.length ? " · waited for you" : ""}${b.limits.length ? ` · at the ${prog(r)?.name ?? r.program} usage limit` : ""}`)
        .on_click((_e, cx) => { this.tlSel = r.id; cx.notify(); })
        // The time it waited for the person, hatched.
        .children(b.waits.map((wt, i) => div().id(`tl-w-${r.id}-${i}`).absolute().top(0).left(wt.x).w(wt.w).h_full()
          .child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.blocked, "55"), 2, 6)).absolute().top(0).left(0).size_full())))
        // The time at the program's usage limit, hatched grey.
        .children(b.limits.map((lt, i) => div().id(`tl-l-${r.id}-${i}`).absolute().top(0).left(lt.x).w(lt.w).h_full()
          .child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.muted, "44"), 2, 6)).absolute().top(0).left(0).size_full())))
        .child(div().absolute().left(0).top(0).w(3).h_full().bg(color))
        .when(going, (el) => el.child(div().absolute().right(0).top(0).w(3).h_full().bg(color).loop("opacity", { from: 0.2, to: 1, period: 1400 })))
        .when(Boolean(label) || b.w > 26, (el) => el.child(h_flex().absolute().left(9).top(0).right(4).h_full().gap(5).items_center()
          .when(b.w > 26 && Boolean(prog(r)), (el) => el.child(programIcon(prog(r), 12)))
          .when(Boolean(label), (el) => el.child(div().truncate().text_size(11).font_medium().text_color(tm.foreground).child(label)))));
    });
    // A run that took over from another at a usage limit: a joint between the two.
    const at = new Map(l.bars.map((b) => [b.id, b]));
    const joints = runs.filter((r) => r.takesOver && at.has(r.takesOver) && at.has(r.id)).map((r) => {
      const a = at.get(r.takesOver), b = at.get(r.id);
      const x = (a.x + a.w + b.x) / 2;
      return div().id(`tl-j-${r.id}`).absolute().left(PADX + x - 8).top(PADY + b.lane * LANE + BAR / 2 - 8).size(16).rounded_full()
        .bg(tm.background).border_1().border_color(tm.muted).flex().items_center().justify_center()
        .text_size(9).text_color(tm.foreground).child("→")
        .tooltip(`${member(r.member)?.name ?? "?"} went on with ${prog(r)?.name ?? r.program} at the usage limit`);
    });
    const axis = l.ticks.map((k, i) => div().id(`tl-t-${i}`).absolute().top(2).left(PADX + k.x - 30).w(60).flex().justify_center()
      .text_size(10).text_color(tm.dim).child(i === 0 || new Date(k.at).getDate() !== new Date(l.ticks[i - 1].at).getDate() ? stamp(k.at) : when(k.at)));
    return v_flex().gap(4)
      .child(h_flex().justify_end().child(tiny("tl-full", "Full view", () => openOverlay({ mod: MOD, kind: "dialog", width: 1280, height: 820, props: { view: "task", id: t.id, timeline: true } }))))
      .child(h_flex().gap(8).items_start()
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(div().id("tl-track").relative().w_full().h(trackH).rounded(8).bg(tm.background).border_1().border_color(tm.border).overflow_hidden()
            .on_size_change((size, cx) => { const w = Math.floor(size.width / zoom); if (w !== this.tlWidth) { this.tlWidth = w; cx.notify(); } })
            .children([...grid, ...breaks, ...gapBands, ...bars, ...joints]))
          .child(div().relative().w_full().h(16).children(axis))))
      .when(Boolean(sel), (el) => el.child(sel.waiting ? this.waitCard(t, sel, now) : this.runCard(t, sel, now)));
  }

  // The small timeline when it is crowded: a thin row per member, names on the
  // left, no text in the bars; the run card below works the same.
  compactTimeline(t, runs, withWaits, now, W) {
    const tm = theme();
    const zoom = Number(settings()?.zoom) || 1;
    const NAMES = 64, BAR = 10, ROW = 16, PADX = 8, PADY = 8;
    const l = timelineLayout(withWaits, now, Math.max(120, W - NAMES - PADX * 2 - 2), { breakPx: 26, gaps: gapsOf(t.runs ?? [], t.history) });
    const order = [];
    for (const r of [...runs].sort((a, b) => a.started - b.started)) if (!order.includes(r.member)) order.push(r.member);
    const rowOf = new Map(order.map((id, i) => [id, i]));
    const H = PADY * 2 + order.length * ROW - (ROW - BAR);
    const byId = new Map(runs.map((r) => [r.id, r]));
    const sel = byId.get(this.tlSel) ?? activeRun(t) ?? runs.at(-1);
    const shade = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
    const RECT = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const prog = (r) => knownNow().find((p) => p.key === r.program) ?? null;
    const grid = l.ticks.map((k, i) => div().id(`tc-grid-${i}`).absolute().left(PADX + k.x).top(0).w(1).h(H).bg(shade(tm.border, "77")));
    const breaks = l.breaks.map((k, i) => div().id(`tc-brk-${i}`).absolute().left(PADX + k.x).top(0).w(k.w).h(H).flex().items_center().justify_center()
      .child(div().text_size(9.5).text_color(tm.dim).child("⋯")));
    const bars = l.bars.map((b) => {
      const r = byId.get(b.id);
      if (r.waiting) return this.waitBar(r, b, { x: PADX + b.x, y: PADY + rowOf.get(r.member) * ROW, h: BAR, on: sel?.id === r.id, label: false });
      const m = member(r.member);
      const color = colorOf(tm, m?.color);
      const going = !r.ended;
      const on = sel?.id === r.id;
      return div().id(`tc-${r.id}`).absolute().left(PADX + b.x).top(PADY + rowOf.get(r.member) * ROW).w(b.w).h(BAR).rounded(3).overflow_hidden().cursor_pointer()
        .bg(shade(color, on ? "ff" : "aa")).when(on, (el) => el.border_1().border_color(tm.foreground))
        .when(going, (el) => el.loop("opacity", { from: 0.5, to: 1, period: 1400 }))
        .tooltip(`${m?.name ?? "?"}${r.program ? ` on ${prog(r)?.name ?? r.program}` : ""} · ${stamp(b.start)} to ${going ? "now" : when(b.end)} · ${span(b.end - b.start)}${b.waits.length ? " · waited for you" : ""}${b.limits.length ? " · at the usage limit" : ""}`)
        .on_click((_e, cx) => { this.tlSel = r.id; cx.notify(); })
        .children([...b.waits.map((wt) => [wt, tm.blocked, "99"]), ...b.limits.map((lt) => [lt, tm.background, "99"])].map(([z, c, a], i) => div().id(`tc-h-${r.id}-${i}`).absolute().top(0).left(z.x).w(z.w).h_full()
          .child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(c, a), 1.5, 4)).absolute().top(0).left(0).size_full())));
    });
    const axis = l.ticks.map((k, i) => div().id(`tc-t-${i}`).absolute().top(2).left(NAMES + PADX + k.x - 30).w(60).flex().justify_center()
      .text_size(10).text_color(tm.dim).child(i === 0 || new Date(k.at).getDate() !== new Date(l.ticks[i - 1].at).getDate() ? stamp(k.at) : when(k.at)));
    const names = v_flex().w(NAMES).flex_none().pt(PADY - 3).children(order.map((id) => {
      const m = member(id);
      return h_flex().h(ROW).gap(5).items_center().px(8)
        .child(dot(colorOf(tm, m?.color), 6))
        .child(div().truncate().text_size(10.5).text_color(tm.muted).child(m?.name ?? id));
    }));
    return v_flex().gap(4)
      .child(h_flex().justify_end().child(tiny("tl-full", "Full view", () => openOverlay({ mod: MOD, kind: "dialog", width: 1280, height: 820, props: { view: "task", id: t.id, timeline: true } }))))
      .child(h_flex().gap(8).items_start()
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().id("tl-track").w_full().h(H).rounded(8).bg(tm.background).border_1().border_color(tm.border).overflow_hidden()
            .on_size_change((size, cx) => { const w = Math.floor(size.width / zoom); if (w !== this.tlWidth) { this.tlWidth = w; cx.notify(); } })
            .child(names.h_full().border_r(1).border_color(tm.border))
            .child(div().flex_1().relative().h_full().children([...grid, ...breaks, ...l.gaps.map((g, i) => this.gapBand(g, i, PADX + g.x, 2, g.w, H - 4, false)), ...bars])))
          .child(div().relative().w_full().h(16).children(axis))))
      .when(Boolean(sel), (el) => el.child(sel.waiting ? this.waitCard(t, sel, now) : this.runCard(t, sel, now)));
  }

  // The timeline's full view (a window of its own): a row per member with its
  // runs and totals, hand-off arrows from one run to the next, zoom with a
  // horizontal scroll, and the run card below.
  fullTimeline(t) {
    const tm = theme();
    const runs = [...(t.runs ?? []), ...this.waitingRuns(t)];
    const now = Date.now();
    const zoom = Number(settings()?.zoom) || 1;
    const factor = this.tlZoom ?? 1;
    const LABEL = 170, BAR = 34, ROW = 52, PADX = 14, PADY = 14;
    const avail = Math.max(400, (this.fullWidth ?? 1100) - LABEL - 2);
    const withWaits = runs.map((r) => ({ ...r, waits: waitsOf(r, t.history), limits: limitsOf(r) }));
    const l = timelineLayout(withWaits, now, avail * factor - PADX * 2, { breakPx: 48, gaps: gapsOf(t.runs ?? [], t.history) });
    const W = avail * factor;
    // Rows: members in the order they first worked.
    const order = [];
    for (const r of [...runs].sort((a, b) => a.started - b.started)) if (!order.includes(r.member)) order.push(r.member);
    const rowOf = new Map(order.map((id, i) => [id, i]));
    const H = PADY * 2 + order.length * ROW - (ROW - BAR);
    const byId = new Map(runs.map((r) => [r.id, r]));
    const barOf = new Map(l.bars.map((b) => [b.id, b]));
    const sel = byId.get(this.tlSel) ?? activeRun(t) ?? runs.at(-1);
    // On open, the list shows the selected run (the newest is at the bottom).
    if (!this.ftShown && sel) { this.ftShown = true; this.ftList.scroll_to_item(runs.indexOf(sel)); }
    const shade = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
    const RECT = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const prog = (r) => knownNow().find((p) => p.key === r.program) ?? null;
    const yOf = (r) => PADY + rowOf.get(r.member) * ROW;
    const grid = l.ticks.map((k, i) => div().id(`ft-grid-${i}`).absolute().left(PADX + k.x).top(0).w(1).h(H).bg(shade(tm.border, "77")));
    const rowsBg = order.map((id, i) => div().id(`ft-row-${i}`).absolute().left(0).top(PADY + i * ROW - (ROW - BAR) / 2).w(W).h(ROW).when(i % 2 === 1, (el) => el.bg(shade(tm.surface, "66"))));
    const breaks = l.breaks.map((k, i) => div().id(`ft-brk-${i}`).absolute().left(PADX + k.x).top(0).w(k.w).h(H).flex().items_center().justify_center()
      .child(div().px(4).py(2).rounded(4).bg(tm.background).text_size(10.5).text_color(tm.dim).child(span(k.ms))));
    // A hand-off: from the end of a run to the start of the run it gave the task to.
    const sorted = [...runs].sort((a, b) => a.started - b.started);
    const arrows = sorted.flatMap((r, i) => {
      const nxt = sorted.slice(i + 1).find((x) => x.member === r.result?.to && x.started >= (r.ended ?? 0) - 1000);
      if (r.result?.action !== "handoff" || !nxt) return [];
      const a = barOf.get(r.id), b = barOf.get(nxt.id);
      if (!a || !b) return [];
      const sx = PADX + a.x + a.w, sy = yOf(r) + BAR / 2, tx = PADX + b.x, ty = yOf(nxt) + BAR / 2;
      const dx = Math.max(14, (tx - sx) / 2);
      const color = shade(colorOf(tm, member(r.member)?.color), "cc");
      const line = PathBuilder.stroke(1.4).move_to(sx, sy).cubic_bezier_to(tx - 4, ty, sx + dx, sy, tx - dx, ty).build();
      const head = PathBuilder.fill().add_polygon([[tx, ty], [tx - 7, ty - 4], [tx - 7, ty + 4]], true).build();
      return [line, head].map((p) => globalThis.window.paint_path(p, color).absolute().top(0).left(0).size_full());
    });
    const bars = l.bars.map((b) => {
      const r = byId.get(b.id);
      if (r.waiting) return this.waitBar(r, b, { x: PADX + b.x, y: yOf(r), h: BAR, on: sel?.id === r.id, label: true });
      const m = member(r.member);
      const color = colorOf(tm, m?.color);
      const going = !r.ended;
      const on = sel?.id === r.id;
      const label = b.w > 110 ? `${prog(r)?.name ?? r.program ?? ""} · ${span(b.end - b.start)}` : b.w > 54 ? span(b.end - b.start) : "";
      return div().id(`ft-${r.id}`).absolute().left(PADX + b.x).top(yOf(r)).w(b.w).h(BAR).rounded(6).overflow_hidden().cursor_pointer()
        .bg(tm.background).border_1().border_color(on ? color : going && runStatus(r) === "blocked" ? tm.blocked : shade(color, "55"))
        .child(div().absolute().top(0).left(0).size_full().bg(shade(color, on ? "66" : "33")))
        .tooltip(`${m?.name ?? "?"}${r.program ? ` on ${prog(r)?.name ?? r.program}` : ""} · ${stamp(b.start)} to ${going ? "now" : when(b.end)} · ${span(b.end - b.start)}${b.waits.length ? " · waited for you" : ""}${b.limits.length ? " · at the usage limit" : ""}`)
        .on_click((_e, cx) => { this.tlSel = r.id; this.ftList.scroll_to_item(runs.indexOf(r)); cx.notify(); })
        .children(b.waits.map((wt, i) => div().id(`ft-w-${r.id}-${i}`).absolute().top(0).left(wt.x).w(wt.w).h_full()
          .child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.blocked, "55"), 2, 6)).absolute().top(0).left(0).size_full())))
        .children(b.limits.map((lt, i) => div().id(`ft-l-${r.id}-${i}`).absolute().top(0).left(lt.x).w(lt.w).h_full()
          .child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.muted, "44"), 2, 6)).absolute().top(0).left(0).size_full())))
        .child(div().absolute().left(0).top(0).w(3).h_full().bg(color))
        .when(going, (el) => el.child(div().absolute().right(0).top(0).w(3).h_full().bg(color).loop("opacity", { from: 0.2, to: 1, period: 1400 })))
        .when(b.w > 24, (el) => el.child(h_flex().absolute().left(9).top(0).right(4).h_full().gap(5).items_center()
          .when(Boolean(prog(r)), (el) => el.child(programIcon(prog(r), 12)))
          .when(Boolean(label), (el) => el.child(div().truncate().text_size(11).font_medium().text_color(tm.foreground).child(label)))));
    });
    const axis = l.ticks.map((k, i) => div().id(`ft-t-${i}`).absolute().top(4).left(PADX + k.x - 30).w(60).flex().justify_center()
      .text_size(10).text_color(tm.dim).child(i === 0 || new Date(k.at).getDate() !== new Date(l.ticks[i - 1].at).getDate() ? stamp(k.at) : when(k.at)));
    // Per member: runs and time worked (without the time waiting for the person).
    const totals = new Map(order.map((id) => [id, { n: 0, ms: 0 }]));
    for (const b of l.bars) {
      const r = byId.get(b.id);
      if (r.waiting) continue;
      const waited = waitsOf(r, t.history).reduce((n, [a, z]) => n + ((z ?? b.end) - a), 0);
      const tt = totals.get(r.member); tt.n++; tt.ms += Math.max(0, b.end - b.start - waited);
    }
    const labels = v_flex().w(LABEL).flex_none().pt(PADY).children(order.map((id) => {
      const m = member(id);
      const tt = totals.get(id);
      return v_flex().h(ROW).pt(2).px(10).gap(1)
        .child(h_flex().gap(6).items_center().child(dot(colorOf(tm, m?.color), 8)).child(div().truncate().text_size(12.5).font_medium().text_color(tm.foreground).child(m?.name ?? id)))
        .child(div().pl(14).text_size(10.5).text_color(tm.dim).child(`${m?.role ? `${m.role} · ` : ""}${tt.n ? `${tt.n} run${tt.n === 1 ? "" : "s"} · ${span(tt.ms)}` : "waiting to start"}`));
    }));
    const first = Math.min(...runs.map((r) => r.started));
    const last = Math.max(...runs.map((r) => r.ended ?? now));
    const zoomBtn = (f, text) => div().id(`ft-z-${f}`).h(22).px(9).flex().items_center().rounded(5).text_size(11).cursor_pointer()
      .when(factor === f, (el) => el.bg(tm.selected).text_color(tm.foreground))
      .when(factor !== f, (el) => el.text_color(tm.muted).hover((x) => x.text_color(tm.foreground)))
      .on_click((_e, cx) => { this.tlZoom = f; cx.notify(); }).child(text);
    return v_flex().size_full().gap(10)
      .child(titleRow(`Timeline · ${t.title}`, closeButton("ft-close", () => this.close())))
      .child(h_flex().gap(14).items_center().text_size(11.5).text_color(tm.muted)
        .child(div().child(`${(t.runs ?? []).length} run${(t.runs ?? []).length === 1 ? "" : "s"} · ${stamp(first)} to ${runs.some((r) => !r.ended) ? "now" : stamp(last)} · ${span(last - first)} in all`))
        .child(h_flex().gap(6).items_center().child(div().w(18).h(10).rounded(2).child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.blocked, "77"), 2, 5)).absolute().top(0).left(0).size_full()).relative()).child("waiting for you"))
        .child(h_flex().gap(6).items_center().child(div().w(18).h(10).rounded(2).relative().child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.muted, "66"), 2, 5)).absolute().top(0).left(0).size_full())).child("at a usage limit"))
        .child(h_flex().gap(6).items_center().child(div().w(18).h(10).rounded(2).relative().child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(tm.ansi3 ?? tm.done, "88"), 2, 5)).absolute().top(0).left(0).size_full())).child("machine busy"))
        .child(div().flex_1())
        .child(h_flex().p(2).gap(2).rounded(7).bg(tm.background).border_1().border_color(tm.input).child(zoomBtn(1, "Fit")).child(zoomBtn(2, "2×")).child(zoomBtn(4, "4×"))))
      .child(h_flex().id("ft-body").w_full().rounded(9).border_1().border_color(tm.border).bg(tm.background).overflow_hidden()
        .on_size_change((size, cx) => { const w = Math.floor(size.width / zoom); if (w !== this.fullWidth) { this.fullWidth = w; cx.notify(); } })
        .child(labels.border_r(1).border_color(tm.border))
        .child(div().id("ft-scroll").flex_1().min_w(0).overflow_x_scroll()
          .child(v_flex().w(W)
            .child(div().relative().w(W).h(H).children([...rowsBg, ...grid, ...breaks, ...l.gaps.map((g, i) => this.gapBand(g, i, PADX + g.x, 4, g.w, H - 8, true)), ...arrows, ...bars]))
            .child(div().relative().w(W).h(22).border_t(1).border_color(tm.border).children(axis)))))
      .child(div().text_size(11).font_semibold().text_color(tm.dim).pt(4).child("EVERY RUN"))
      .child(v_flex().id("ft-list").flex_1().min_h(0).gap(4).pr(8).overflow_y_scrollbar().track_scroll(this.ftList)
        .children(runs.map((r, i) => (r.waiting ? this.waitCard(t, r, now) : r.id === sel?.id ? this.runCard(t, r, now) : this.runLine(t, r, i, now)))));
  }

  // ---- a task that waits for its member ----

  // A task handed to a member who works on another task waits: a run-like entry
  // from the hand-off to now, drawn dashed. None while a run goes.
  waitingRuns(t) {
    if (!t.queued || t.column !== "doing" || activeRun(t)) return [];
    const m = member(t.assignee);
    if (!m) return [];
    const since = Math.max(0, ...(t.runs ?? []).map((r) => r.ended ?? 0)) || t.updated || Date.now();
    const on = busyOn(m.id, t);
    // The machine's pause gate or a usage limit holds it, else the member is busy.
    const gate = t.wait ? gapKind(t.wait) : null;
    return [{ id: "__waiting", member: m.id, started: since, ended: null, waiting: true, waits: [], limits: [], kind: gate?.kind ?? "member",
      label: gate?.label ?? "waiting",
      text: gate ? `${t.wait.replace(/ before .* starts$/, "")} before ${m.name} starts` : on.length ? `Waits for ${m.name}, who works on "${on[0].title}"` : `Waits for ${m.name} to start: on the next pass`,
      other: gate ? null : on[0]?.id ?? null }];
  }

  waitBar(r, b, { x, y, h, on, label }) {
    const tm = theme();
    const m = member(r.member);
    const color = colorOf(tm, m?.color);
    return div().id(`tw-${b.lane}-${Math.round(b.x)}`).absolute().left(x).top(y).w(b.w).h(h).rounded(h > 20 ? 6 : 3).overflow_hidden()
      .border_1().border_dashed().border_color(on ? color : tm.muted).cursor_pointer()
      .loop("opacity", { from: 0.55, to: 1, period: 2400 })
      .tooltip(r.text)
      .on_click((_e, cx) => { this.tlSel = r.id; cx.notify(); })
      .when(label && b.w > 60, (el) => el.child(div().absolute().left(8).top(0).right(4).h_full().flex().items_center()
        .child(div().truncate().text_size(11).text_color(tm.muted).child(`${m?.name ?? "?"} · ${r.label ?? "waiting"}`))));
  }

  waitCard(t, w, now) {
    const tm = theme();
    const m = member(w.member);
    return v_flex().gap(8).p(12).rounded(9).border_1().border_dashed().border_color(tm.border).bg(tm.surface)
      .child(h_flex().gap(10).items_center()
        .child(memberChip(m, { short: true }))
        .child(div().text_size(11.5).text_color(tm.muted).child(`has the task, waiting since ${when(w.started)} · ${span(now - w.started)}`))
        .child(div().flex_1())
        .when(Boolean(w.other), (el) => el.child(tiny("tw-other", "Open that task", () => openOverlay({ mod: MOD, kind: "dialog", width: 700, height: 740, props: { view: "task", id: w.other } })))))
      .child(div().text_size(12).text_color(tm.foreground).child(`${w.text}.${w.other ? " It starts here when that one is done." : " It starts by itself when that clears."}`));
  }

  // Why the work paused between two runs (gapsOf): a band between the bars, hatched
  // for the machine's pause gate, the run limit and a usage limit, plain otherwise.
  gapBand(g, i, x, y, w, h, label) {
    const tm = theme();
    const shade = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
    const color = { busy: tm.ansi3 ?? tm.done, limit: tm.muted, runlimit: tm.blocked }[g.kind] ?? tm.dim;
    const hatched = g.kind === "busy" || g.kind === "limit" || g.kind === "runlimit";
    const RECT = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    return div().id(`gap-${i}`).absolute().left(x).top(y).w(Math.max(3, w)).h(h).rounded(4).overflow_hidden()
      .bg(shade(color, "18")).tooltip(`${g.text} · ${span(g.to - g.from)}`)
      .when(hatched, (el) => el.child(globalThis.window.paint_path(RECT(), Background.pattern_slash(shade(color, "40"), 1.5, 7)).absolute().top(0).left(0).size_full()))
      .when(label && w > 64, (el) => el.child(div().absolute().left(0).right(0).top(0).h_full().flex().items_center().justify_center().px(4)
        .child(div().truncate().text_size(10).text_color(color).child(g.label))));
  }

  // One run in the full view's list, folded: a click opens its card.
  runLine(t, r, i, now) {
    const tm = theme();
    const m = member(r.member);
    const p = knownNow().find((x) => x.key === r.program) ?? null;
    const status = r.ended ? null : runStatus(r);
    const res = r.result;
    const next = (t.runs ?? []).find((x) => x.takesOver === r.id);
    const what = res ? (res.action === "handoff" ? `→ ${member(res.to)?.name ?? res.to ?? "?"}` : res.action === "done" ? "Finished" : res.action)
      : r.exit === "limit-switch" ? `Moved to ${knownNow().find((x) => x.key === next?.program)?.name ?? next?.program ?? "the fallback"} at the usage limit`
      : r.ended ? `Ended (${r.exit ?? "?"})` : STATUS_WORDS[status] ?? "Starting";
    return h_flex().id(`ft-line-${r.id}`).h(36).overflow_hidden().px(12).gap(10).items_center().rounded(8).cursor_pointer().flex_none()
      .bg(tm.surface).hover((x) => x.bg(tm.hover))
      .on_click((_e, cx) => { this.tlSel = r.id; cx.notify(); })
      .child(div().flex_none().min_w(24).whitespace_nowrap().text_size(11).text_color(tm.dim).child(`#${i + 1}`))
      .child(div().flex_none().w(90).child(memberChip(m, { short: true })))
      .child(div().flex_none().w(16).child(p ? programIcon(p, 12) : div()))
      .child(div().flex_none().w(150).text_size(11.5).text_color(tm.muted).child(`${stamp(r.started)}–${r.ended ? when(r.ended) : "now"} · ${span((r.ended ?? now) - r.started)}`))
      .child(div().flex_none().text_size(11.5).font_medium().text_color(res?.action === "blocked" ? tm.blocked : tm.foreground).child(what))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(tm.dim).child((res?.summary ?? "").replace(NOTE_TAIL, "").replace(/\s+/g, " ")))
      .when(Boolean(status), (el) => el.child(statusGlyph(status, 10)));
  }

  // One run from the timeline: who, when and how long, what it ended with, its
  // history lines, and what can be done with its session.
  runCard(t, r, now) {
    const tm = theme();
    const m = member(r.member);
    const i = (t.runs ?? []).indexOf(r);
    const status = r.ended ? null : runStatus(r);
    const pane = paneOf(r);
    const reach = isLive(r) && !r.closed;
    const end = r.ended ?? now;
    const res = r.result;
    const waited = waitsOf(r, t.history).reduce((n, [a, b]) => n + ((b ?? end) - a), 0);
    const progOf = (x) => knownNow().find((p) => p.key === x?.program)?.name ?? x?.program ?? null;
    // A run that moved to the member's fallback at a usage limit, and the run that took over.
    const next = (t.runs ?? []).find((x) => x.takesOver === r.id);
    const prev = r.takesOver ? (t.runs ?? []).find((x) => x.id === r.takesOver) : null;
    const reset = r.limit?.until ? ` (reset ${r.limit.until})` : "";
    const what = res ? (res.action === "handoff" ? `Handed off to ${member(res.to)?.name ?? res.to ?? "?"}` : res.action === "done" ? "Finished" : res.action)
      : r.exit === "limit-switch" ? `Moved to ${progOf(next) ?? "the fallback program"} at the ${progOf(r) ?? ""} usage limit${reset}`
      : r.ended ? `Ended (${r.exit ?? "?"})`
      : r.limit ? `At the ${progOf(r) ?? ""} usage limit${reset}`
      : STATUS_WORDS[status] ?? "Starting";
    const lines = (t.history ?? []).filter((h) => h.at >= r.started - 1000 && h.at <= end + 5000 && (!h.member || h.member === r.member));
    return v_flex().gap(8).p(12).rounded(9).border_1().border_color(tm.border).bg(tm.surface)
      .child(h_flex().gap(10).items_center()
        .child(div().text_size(11).text_color(tm.dim).child(`#${i + 1}`))
        .child(memberChip(m, { short: true }))
        .when(Boolean(progOf(r)), (el) => el.child(div().text_size(11.5).text_color(tm.dim).child(progOf(r))))
        .child(div().text_size(11.5).text_color(tm.muted).child(`${stamp(r.started)} to ${r.ended ? when(r.ended) : "now"} · ${span(end - r.started)}${waited > 30000 ? ` (waited ${span(waited)} for you)` : ""}`))
        .when(Boolean(status), (el) => el.child(statusGlyph(status, 10)))
        .when(Boolean(r.background) && !pane && reach, (el) => el.child(div().text_size(10.5).text_color(tm.dim).child("background")))
        .child(div().flex_1())
        .when(reach, (el) => el
          .child(tiny(`tl-peek-${r.id}`, "Peek", () => run("terminal.peek", { terminal: r.terminal })))
          .child(tiny(`tl-go-${r.id}`, pane ? "Go to" : "Open as tab", () => { this.close(); goTo(r, `${t.title} · ${m?.name ?? "run"}`, t); })))
        .when(reach && !r.ended, (el) => el.child(tiny(`tl-stop-${r.id}`, "Stop", (_e, cx) => this.run(cx, () => endRun(t.id, r.id, "stopped")), { danger: true })))
        .when(!reach && !r.background && Boolean(r.tab) && Boolean(r.ended), (el) => el.child(tiny(`tl-tab-${r.id}`, "Open tab", () => { this.close(); goTo(r); })))
        .when(!reach && !(Boolean(r.tab) && Boolean(r.ended) && !r.background), (el) => el.child(div().text_size(11).text_color(tm.dim).child("Session closed"))))
      .child(h_flex().gap(8).items_start()
        .child(div().flex_1().min_w(0).text_size(12).text_color(res?.action === "blocked" ? tm.blocked : tm.foreground)
          .child(`${what}${res?.summary ? `: ${res.summary.replace(NOTE_TAIL, "")}` : ""}`))
        .when(Boolean(res?.note), (el) => el.child(tiny(`tl-note-${r.id}`, "Full note", () => openOverlay({ mod: MOD, kind: "dialog", width: 1080, height: 760, props: { view: "files", id: t.id, file: res.note } }))))
        // The handover the engine wrote for the run that took over.
        .when(r.exit === "limit-switch" || Boolean(prev), (el) => el.child(tiny(`tl-ho-${r.id}`, "Handover", () => openOverlay({ mod: MOD, kind: "dialog", width: 1080, height: 760, props: { view: "files", id: t.id, file: `handover.${prev ? prev.id : r.id}.md` } })))))
      .when(Boolean(prev), (el) => el.child(div().text_size(11.5).text_color(tm.muted).child(`Took over from ${progOf(prev) ?? "the first program"} at its usage limit, with the handover of run #${(t.runs ?? []).indexOf(prev) + 1}.`)))
      .when(lines.length > 0, (el) => el.child(v_flex().gap(3).pt(6).border_t(1).border_color(tm.border)
        .children(lines.map((h, k) => h_flex().id(`tl-h-${k}`).gap(8).items_start().text_size(11)
          .child(div().flex_none().w(36).text_color(tm.dim).child(when(h.at)))
          .child(div().flex_1().min_w(0).text_color(tm.muted).child(String(h.text).replace(NOTE_TAIL, "")))))));
  }

  prList(t) {
    const tm = theme();
    const look = { OPEN: ["Open", tm.working], MERGED: ["Merged", tm.accent], CLOSED: ["Closed", tm.dim] };
    return v_flex().gap(2).children(prLinks(t).map((url, i) => {
      const p = prInfo[url];
      const num = url.split("/").pop();
      const [word, color] = p?.isDraft && p.state === "OPEN" ? ["Draft", tm.muted] : look[p?.state] ?? [p?.error ? "?" : "…", tm.dim];
      return h_flex().id(`pr-${i}`).items_center().gap(8).px(6).py(4).rounded(6).cursor_pointer()
        .hover((s) => s.bg(tm.hover))
        .on_click(() => { openFile(url).catch(() => {}); }) // xdg-open on Linux (state.js)
        .child(div().flex_none().text_size(12).font_medium().text_color(tm.accent).child(`#${num}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(tm.foreground).child(p?.title ?? url.replace("https://github.com/", "")))
        .child(div().flex_none().text_size(11).text_color(color).child(word));
    }));
  }

  // The task's id: selectable text, and a click on the chip copies it.
  idChip(t) {
    const tm = theme();
    const copied = this.copiedId && Date.now() - this.copiedId < 1500;
    return h_flex().id("task-id").flex_none().items_center().gap(5).px(6).py(1).rounded(5).bg(tm.raised).cursor_pointer()
      .hover((s) => s.bg(tm.hover))
      .on_click((_e, cx) => {
        cx.write_to_clipboard(t.id);
        this.copiedId = Date.now();
        cx.notify();
        cx.timer.after(1600, (cx) => cx.notify());
      })
      .child(div().font_family(settings().font_family).text_size(11).text_color(tm.muted)
        .child(TextView.markdown(`task-id-${t.id}`, t.id).selectable(true).scrollable(false)))
      .child(div().text_size(10.5).text_color(copied ? tm.working : tm.dim).child(copied ? "copied" : "copy"));
  }

  details(t) {
    const tm = theme();
    const m = member(t.assignee);
    const active = activeRun(t);
    const status = active ? runStatus(active) : null;
    const space = spaces().find((s) => s.id === t.space);
    const col = column(t.column);
    // The program the run uses (a fallback at a usage limit), else the member's first choice.
    const prog = knownNow().find((p) => p.key === (active?.program ?? m?.program));
    const model = active?.program && active.program !== m?.program ? active.model : m?.model;
    const hist = [...(t.history ?? [])].reverse();
    const blockedNow = status === "blocked" || (active && t.attention);
    const canStart = Boolean(m) && !active && !depsOpen(t).length;
    const needsYou = Boolean(t.attention) || status === "blocked";
    // Joined buttons: the running agent's (Restart, Nudge) and the task's (Assign, column, Edit).
    // A menu's caret: the same icon size open (up) and closed (down).
    const caret = (open) => svg(`mods/${MOD}/${open ? "chevron-up" : "chevron-down"}.svg`).size(12).flex_none().text_color(tm.muted);
    const seg = (id, text, action, opts = {}) => div().id(id).h(28).px(11).flex().items_center().gap(5).text_size(12).font_medium()
      .text_color(tm.foreground).when(Boolean(opts.on), (el) => el.bg(tm.selected))
      .when(opts.disabled, (el) => el.opacity(0.45))
      .when(!opts.disabled, (el) => el.cursor_pointer().hover((x) => x.bg(tm.hover)).on_click((e, cx) => { cx.stop_propagation(); action(e, cx); }))
      .child(text)
      .when(opts.caret !== undefined, (el) => el.child(caret(opts.caret)));
    const group = (items) => h_flex().flex_none().rounded(7).border_1().border_color(tm.input).bg(tm.raised).overflow_hidden()
      .children(items.filter(Boolean).map((it, i) => (i ? it.border_l(1).border_color(tm.input) : it)));
    const deleteLabel = !this.confirmDelete ? "Delete task…" : !this.wtCheck ? "Checking…" : this.wtCheck.wts.length ? "Delete task and worktree" : "Really delete";
    const doDelete = (_e, cx) => {
        if (!this.confirmDelete) { this.askDelete(t, cx); return; }
        const wts = this.wtCheck?.wts ?? [];
        const machine = t.machine ?? null;
        // The task first: the engine ends its run, which frees the worktree.
        // Wait for the engine: closing first cancels a remote send before it is written.
        this.run(cx, async () => {
          await removeTask(t.id);
          closeSpacesIn(machine, wts);
          for (const w of wts) {
            const err = await dropWorktree(machine, w);
            if (err) notify({ title: "Worktree not removed", body: `${w.path}: ${err}`.slice(0, 300), level: "error", timeout: 12000 });
          }
          this.close();
        });
      };
    const item = (id, text, action, opts = {}) => h_flex().id(id).h(30).px(10).items_center().rounded(6).text_size(12)
      .text_color(opts.danger ? tm.blocked : tm.foreground).when(opts.disabled, (el) => el.opacity(0.45))
      .when(!opts.disabled, (el) => el.cursor_pointer().hover((x) => x.bg(tm.hover)).on_click((e, cx) => { cx.stop_propagation(); action(e, cx); }))
      .child(text);
    const leftovers = (t.runs ?? []).some(leftOver);
    const more = Popover.new("task-more").anchor("bottom_right").open(Boolean(this.moreOpen))
      .on_open_change((o, cx) => { this.moreOpen = o; if (!o) this.confirmDelete = false; cx.notify(); })
      .trigger(h_flex().id("more").h(30).px(11).items_center().rounded(7).flex_none().cursor_pointer()
        .border_1().border_color(tm.input).bg(this.moreOpen ? tm.hover : tm.raised).hover((x) => x.bg(tm.hover))
        .gap(5).text_size(12).font_medium().text_color(tm.foreground).child("More").child(caret(Boolean(this.moreOpen))))
      .content(v_flex().w(240).p(4).gap(2).rounded(9).border_1().border_color(tm.border).bg(tm.popover).shadow_lg()
        .when(leftovers, (el) => el.child(item("tidy", "Close finished runs", (_e, cx) => { this.moreOpen = false; this.run(cx, () => tidy(task(t.id))); })))
        .when(leftovers, (el) => el.child(div().h(1).mx(6).my(2).bg(tm.border)))
        .child(item("delete", deleteLabel, (e, cx) => doDelete(e, cx), { danger: true, disabled: this.busy || (this.confirmDelete && !this.wtCheck) }))
        .when(this.confirmDelete && Boolean(this.wtCheck), (el) => el.child(div().px(10).pb(4).text_size(10.5).text_color(tm.dim).child("Click again to delete. Close this menu to keep it."))));
    // With nothing to tidy, Delete is the menu's only item: show it inline instead.
    const inlineDelete = h_flex().flex_none().items_center().gap(8)
      .when(this.confirmDelete, (el) => el.child(button("delete-cancel", "Cancel", (_e, cx) => { this.confirmDelete = false; this.wtCheck = null; cx.notify(); }, { h: 30, px: 11, disabled: this.busy })))
      .child(button("delete", deleteLabel, (e, cx) => doDelete(e, cx), { h: 30, px: 11, danger: true, disabled: this.busy || (this.confirmDelete && !this.wtCheck) }));
    const actions = h_flex().flex_wrap().gap(8).items_center()
      .when(needsYou, (el) => el.child(button("unblock", "Unblock in tab ↗", (_e, cx) => this.run(cx, async () => { await unblockInTab(task(t.id)); this.close(); }), { primary: true, disabled: this.busy })))
      .when(canStart, (el) => el.child(button("start", `▶ Start ${m.name}`, (_e, cx) => this.run(cx, () => launch(task(t.id))), { primary: true, disabled: this.busy })))
      .when(Boolean(active), (el) => el.child(group([
        seg("restart", "↻ Restart", (_e, cx) => this.run(cx, () => restart(task(t.id))), { disabled: this.busy }),
        seg("nudge", "Nudge", (_e, cx) => this.run(cx, () => nudge(task(t.id))), { disabled: this.busy }),
      ])))
      .child(group([
        seg("assign", "Assign", (_e, cx) => { this.pick = this.pick === "assign" ? null : "assign"; cx.notify(); }, { on: this.pick === "assign", caret: this.pick === "assign" }),
        seg("move", col.name, (_e, cx) => { this.pick = this.pick === "move" ? null : "move"; cx.notify(); }, { on: this.pick === "move", caret: this.pick === "move" }),
        seg("edit", "Edit", (_e, cx) => { this.editing = true; this.title.set_value(t.title); this.desc.setValue(t.description ?? ""); this.hint = ""; this.draft = { ...this.draft, title: t.title, description: t.description ?? "", space: t.space, assignee: t.assignee, column: t.column, dependsOn: [...(t.dependsOn ?? [])] }; cx.notify(); this.title.focus(); }),
      ]))
      .child(div().flex_1())
      .child(leftovers ? more : inlineDelete);
    const wtLine = !this.confirmDelete || !this.wtCheck ? null
      : this.wtCheck.error ? `Could not check its worktree: ${this.wtCheck.error}. Delete keeps it.`
      : this.wtCheck.wts.some((w) => w.dirty) ? `Its worktree ${this.wtCheck.wts[0].path.split("/").pop()} goes too, and its uncommitted changes will be lost. The branch stays.`
      : this.wtCheck.wts.length ? `Its worktree ${this.wtCheck.wts[0].path.split("/").pop()} goes too. The branch stays.` : null;
    const picker = this.pick === "assign"
      ? chips("pa", teamWorkers().map((x) => ({ id: x.id, label: `${x.name} · ${x.role}`, color: x.color })), t.assignee, (id, cx) => {
          this.pick = null; this.run(cx, () => updateTask(t.id, { assignee: id }));
        })
      : this.pick === "move"
        ? chips("pm", COLUMNS.map((c) => ({ id: c.id, label: c.name })), t.column, (id, cx) => {
            this.pick = null;
            this.run(cx, async () => { await updateTask(t.id, { column: id }); if (id === "doing" && m && !active) await launch(task(t.id)); });
          })
        : null;
    return v_flex().size_full()
      .child(titleRow(t.title, h_flex().items_center().gap(8)
        .when(Boolean(status), (el) => el.child(h_flex().items_center().gap(5).text_size(11).text_color(status === "blocked" ? tm.blocked : tm.dim).child(STATUS_WORDS[status] ?? status).child(statusGlyph(status))))
        .when(this.hasDir === true, (el) => el.child(div().id("files").flex_none().w(26).h(26).rounded(6).flex().items_center().justify_center()
          .text_color(tm.dim).cursor_pointer().hover((s) => s.bg(tm.hover).text_color(tm.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: MOD, kind: "dialog", width: 1080, height: 760, props: { view: "files", id: t.id } }); })
          .child(svg(`mods/${MOD}/folder.svg`).size(15).text_color(tm.dim))))
        .child(closeButton("close", () => this.close()))))
      .child(h_flex().pt(6).items_center().gap(10).text_size(11.5)
        .child(h_flex().items_center().gap(5).px(7).py(2).rounded(5).bg(tm.raised).text_color(tm.muted).child(col.name))
        .child(memberChip(m))
        .when(Boolean(prog), (el) => el.child(h_flex().items_center().gap(4).text_color(tm.dim).child(programIcon(prog, 12)).child(prog.name)))
        .when(Boolean(model), (el) => el.child(div().text_color(tm.dim).child(model)))
        .child(div().flex_1())
        .child(this.idChip(t))
        .when(Boolean(space), (el) => el.child(div().text_color(tm.dim).truncate().child(`${space.name}`))))
      .when(Boolean(this.error), (el) => el.child(div().mt(8).p(8).rounded(6).bg(tm.surface).text_size(12).text_color(tm.blocked).child(this.error)))
      .when(Boolean(t.attention), (el) => el.child(this.text.noteBox(t)))
      .when(status === "limited", (el) => el.child(div().mt(8).p(8).rounded(6).bg(tm.surface).text_size(12).text_color(tm.muted).child(limitLine(runLimit(active), m?.name, prog?.name))))
      .when(Boolean(blockedNow && active), (el) => el.child(h_flex().mt(6).gap(6).items_center()
        .child(div().flex_1().child(field(this.answer, this.focusedField === "answer", { h: 30 })))
        .child(tiny("answer-go", "Send", (_e, cx) => this.sendAnswer(cx)))
        .child(tiny("answer-peek", "Peek", () => run("terminal.peek", { terminal: active.terminal })))))
      .child(v_flex().id("task-scroll").flex_1().min_h(0).overflow_y_scrollbar().pr(4)
        .child(section("Description", this.text.descTools(t)))
        .child(this.text.descBox(t))
        .when(prLinks(t).length > 0, (el) => el.child(section("Pull requests")).child(this.prList(t)))
        .when((t.dependsOn ?? []).length > 0, (el) => el.child(section("Depends on", depsOpen(t).length ? div().text_size(11).text_color(tm.dim).child("waits until all are in Review or Done") : null)).child(this.depList(t)))
        .when(attachments(t).length > 0, (el) => el
          .child(section("Attachments"))
          .child(h_flex().flex_wrap().gap(6).items_start().children(attachments(t).map((a, i) =>
            fileChip(`att-${i}`, a, t.machine ? {} : { open: () => { openFile(fileOf(t, a)).catch(() => {}); }, src: attachmentSrc(null, t.id, a) })))))
        .child(section("Runs", div().text_size(11).text_color(tm.dim).truncate().child(where(t))))
        .when(Boolean(t.worktree?.path), (el) => el.child(h_flex().items_center().gap(8).pb(6).text_size(11.5)
          .child(div().flex_1().min_w(0).truncate().text_color(tm.muted).child(`⎇ ${t.worktree.branch} · ${t.machine ? `${t.machine}:` : ""}${t.worktree.path}`))
          .when(!active, (el) => el.child(tiny("wt-remove", "Remove worktree", (_e, cx) => this.run(cx, () => removeWorktree(task(t.id))))))))
        .child(this.timeline(t))
        .child(section("History"))
        // Folded by default: the count and the newest entry; a click shows them all.
        .when(hist.length > 0, (el) => el.child(h_flex().id("hist-toggle").gap(6).items_center().py(3).rounded(5).cursor_pointer()
          .hover((st) => st.bg(tm.hover))
          .on_click((_e, cx) => { this.histOpen = !this.histOpen; cx.notify(); })
          .child(svg(`mods/${MOD}/${this.histOpen ? "chevron-down" : "chevron-right"}.svg`).size(11).flex_none().text_color(tm.dim))
          .child(div().flex_none().text_size(11.5).font_medium().text_color(tm.muted).child(`${hist.length} ${hist.length === 1 ? "entry" : "entries"}`))
          .when(!this.histOpen, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(tm.dim)
            .child(`latest ${when(hist[0].at)}: ${String(hist[0].text).replace(/\s*\(full note: [^)\s]+\)$/, "").replace(/\s+/g, " ")}`)))))
        .when(Boolean(this.histOpen), (el) => el.child(v_flex().pl(17).pt(4)
          .children(hist.map((h, i) => {
          const who = member(h.member);
          return h_flex().items_start().gap(8).py(4).text_size(11.5)
            .child(div().flex_none().w(36).text_color(tm.dim).child(when(h.at)))
            .child(dot(who ? colorOf(tm, who.color) : tm.dim, 7).mt(5))
            .child(div().flex_1().min_w(0).text_color(tm.muted).child(h.note ? h.text.replace(/\s*\(full note: [^)\s]+\)$/, "") : h.text))
            // A shortened entry: its whole text is a note file in the task folder.
            .when(Boolean(h.note), (el) => el.child(tiny(`note-${i}`, "Full note", () => openOverlay({ mod: MOD, kind: "dialog", width: 1080, height: 760, props: { view: "files", id: t.id, file: h.note } }))));
        }))))
        .when(!hist.length, (el) => el.child(div().text_size(12).text_color(tm.dim).child("Nothing yet."))))
      .when(Boolean(picker), (el) => el.child(div().pt(10).child(picker)))
      .child(div().pt(12).child(actions))
      .when(Boolean(wtLine), (el) => el.child(div().pt(6).text_size(11.5).text_color(tm.blocked).child(wtLine)));
  }

  render(cx) {
    const tm = theme();
    const t = this.id ? task(this.id) : null;
    const body = props()?.timeline && t ? this.fullTimeline(t) : this.editing || !t ? this.form(t, cx) : this.details(t);
    return v_flex().id("task-view").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_drop((e, cx) => this.addFiles(e.paths, cx))
      .size_full().p(18).bg(tm.popover).text_color(tm.foreground).text_size(12.5)
      .child(body);
  }
}
