// The Team roster, a tab (palette "Board team"). A Gantt chart per team
// that a board with tasks uses, on every machine: one row per member, each run
// a bar from its start to its end on a real time axis, so idle time shows as
// gaps. Bars are colored by task, so a task's way through the team (planner,
// builder, reviewer, tester) reads as one color moving down the rows; hovering
// a bar lights up every bar of that task. Time a run waited for the person is
// hatched red, time at a usage limit hatched grey.
import { View, div, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, openOverlay } from "herdr";
import { isWatchdog, MOD, PALETTE, served, stateOf, tasks, activeRun, runStatus, member, ctxOfTask, boardById, capacityOf, statesGen } from "./state.js";
import { statusGlyph, section, titleRow, dot, colorOf, chips } from "./ui.js";
import { span } from "./timeline.js";
import { incidentsOf, totals, KINDS, INSTANT, youSpans, limitSpans } from "./incidents.js";
import { namePanes } from "./watch.js";

const WINDOWS = [
  { id: "8h", label: "8 h", ms: 8 * 3600000, step: 3600000 },
  { id: "24h", label: "24 h", ms: 24 * 3600000, step: 3 * 3600000 },
  { id: "3d", label: "3 days", ms: 3 * 86400000, step: 12 * 3600000 },
  { id: "7d", label: "7 days", ms: 7 * 86400000, step: 86400000 },
];
const NAME_W = 150;  // the member column
const BAR = 16;      // a bar's height
const LANE = 20;     // a lane's height (bar and gap)
const PADY = 6;      // above and below a member's lanes
// A task's color: the same on every redraw, spread over the palette.
const colorKey = (key) => { let h = 0; for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0; return PALETTE[h % PALETTE.length]; };
const INC_SHOWN = 12; // incidents listed before "Show all"
// The app stops a render after 50 ms ("interrupted"), and a hover redraws the
// whole tab. So a redraw only shows incidents already read; a timer, which has a
// time limit of its own, reads the missing ones, INC_BATCH ms at a time.
const INC_BATCH = 15;
const DONE_AFTER = 10 * 60000; // ms after its end, a run no longer changes: its bar's texts are kept
const INC_KEEP = 25000; // ms: an open incident's length is this old at most
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const since = (ms) => (ms ? span(Math.max(0, Date.now() - ms)) : "");
const base = (p) => (p ? p.split("/").filter(Boolean).pop() : null);
const two = (n) => (n < 10 ? `0${n}` : `${n}`);
const hhmm = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const stamp = (ms) => {
  const d = new Date(ms);
  const n = new Date();
  return n.getDate() === d.getDate() && n.getMonth() === d.getMonth() && n.getFullYear() === d.getFullYear() ? hhmm(ms) : `${DAYS[d.getDay()]} ${hhmm(ms)}`;
};
const shade = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
const RECT = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
const hatch = (color) => globalThis.window.paint_path(RECT(), Background.pattern_slash(color, 2, 6)).absolute().top(0).left(0).size_full();

// Each team a board with tasks uses, per machine: its tasks and, per member,
// the runs in the window [from, now], their lanes, what runs now and what waits.
export function rosterOf(machines, stateOfM, allTasks, memberOf, from, now = Date.now()) {
  const out = [];
  for (const machine of machines) {
    const st = stateOfM(machine);
    if (!st) continue;
    const used = new Map(); // team id -> board ids
    for (const b of st.boards ?? []) if (b.team) used.set(b.team, [...(used.get(b.team) ?? []), b.id]);
    for (const team of st.teams ?? []) {
      const boards = used.get(team.id);
      if (!boards?.length) continue;
      const mine = allTasks.filter((t) => (t.machine ?? null) === machine && boards.includes(t.board));
      if (!mine.length) continue; // a board with no tasks yet: nothing to show for its team
      const lives = mine.map((t) => activeRun(t)); // once per task, not once per member
      const members = team.members.filter((m) => !isWatchdog(m)).map((m) => {
        const bars = [];
        const queue = [];
        let running = 0;
        let last = 0;
        for (const [i, t] of mine.entries()) {
          const live = lives[i];
          if (live?.member === m.id) running++;
          else if (!live && t.column === "doing" && memberOf(t)?.id === m.id) queue.push(t);
          for (const r of t.runs ?? []) {
            if (r.member !== m.id || !r.started) continue;
            if (r.ended) last = Math.max(last, r.ended);
            const end = r.ended ?? (r === live ? now : r.started);
            if (end < from) continue;
            bars.push({ task: t, run: r, start: Math.max(from, r.started), end: Math.max(end, r.started + 1000), going: r === live });
          }
        }
        bars.sort((a, b) => a.start - b.start);
        // Overlapping runs (capacity above 1, or several boards) get lanes of their own.
        const ends = [];
        for (const b of bars) {
          let lane = ends.findIndex((e) => e <= b.start);
          if (lane < 0) { lane = ends.length; ends.push(0); }
          ends[lane] = b.end;
          b.lane = lane;
        }
        queue.sort((a, b) => (a.updated ?? 0) - (b.updated ?? 0));
        const gate = st.limitGates?.[m.program];
        return { member: m, bars, lanes: Math.max(1, ends.length), running, queue, last, limit: gate?.until > now ? gate.until : null };
      });
      for (const x of members) x.pileUp = x.queue.length > 0 && members.some((y) => y !== x && !y.running);
      out.push({ machine, team, boards: boards.length, members, tasks: mine, watchdog: watchdogRow(team, st, boards, from, now) });
    }
  }
  return out;
}

// The team's Watchdog, a row of its own under the members: when its board
// sessions worked or waited for the person (watchers[board].spans in the
// engine's state). It never works on a task, so it is not in the members' counts.
export function watchdogRow(team, st, boardIds, from, now = Date.now()) {
  const wd = team.members.find(isWatchdog);
  if (!wd) return null;
  const bars = [];
  let last = 0;
  let running = 0;
  for (const bid of boardIds) {
    const w = st?.watchers?.[bid];
    if (!w) continue;
    for (const sp of w.spans ?? []) {
      const end = sp.end ?? now;
      last = Math.max(last, sp.end ?? 0);
      if (end < from) continue;
      bars.push({ board: bid, span: sp, start: Math.max(from, sp.start), end: Math.max(end, sp.start + 1000), going: !sp.end });
    }
    if (w.terminal && !w.stopped) running++;
  }
  bars.sort((a, b) => a.start - b.start);
  const ends = [];
  for (const b of bars) {
    let lane = ends.findIndex((e) => e <= b.start);
    if (lane < 0) { lane = ends.length; ends.push(0); }
    ends[lane] = b.end;
    b.lane = lane;
  }
  return { member: wd, bars, lanes: Math.max(1, ends.length), running, last };
}

export class RosterView extends View {
  init(_props, cx) {
    let saved = null;
    try { saved = localStorage.getItem("roster.window"); } catch {}
    this.window = WINDOWS.find((w) => w.id === saved) ?? WINDOWS[1];
    this.width = 0;      // the root's width, from on_size_change
    this.hover = null;   // "<machine>|<task id>" under the pointer: its bars light up
    this.hoverInc = null; // the incident under the pointer: its span is marked on the chart
    this.kind = null;    // the incident kind the log is filtered to, or null for all
    this.allInc = false; // the log shows every incident, not the first INC_SHOWN
    // The engines' changes redraw the chart; this moves "now" between them.
    cx.timer.every(30000, (cx) => cx.notify());
    this.done = new Map(); // "<machine>|<task id>|<run id>" -> a finished run's { title, day, you, limit, tip }
    this.incs = new Map(); // "<machine>|<task id>" -> { gen, win, at, list }
    this.incWant = [];     // tasks the last redraw had no up-to-date incidents for
    cx.timer.every(100, (cx) => { if (this.incWant.length && this.readIncidents()) cx.notify(); });
    cx.timer.every(2000, () => namePanes("Team", "All boards · Team"));
  }

  openTask(id) {
    openOverlay({ mod: MOD, kind: "dialog", width: 700, height: 740, props: { view: "task", id } });
  }
  openMember(machine, team, id) {
    openOverlay({ mod: MOD, kind: "dialog", width: 980, height: 660, props: { view: "teams", machine, team, id } });
  }

  // The left column: who, and what they do now.
  nameCell(group, x, h) {
    const tm = theme();
    const m = x.member;
    const statuses = x.bars.filter((b) => b.going).map((b) => (b.task.attention ? "blocked" : runStatus(b.run)));
    const head = statuses.includes("blocked") ? "blocked" : statuses.includes("working") ? "working" : statuses.includes("limited") ? "limited" : statuses.find(Boolean) ?? null;
    const now = x.limit ? `limit until ${hhmm(x.limit)}`
      : x.running ? `${x.running} running${capacityOf(m) > 1 ? ` of ${capacityOf(m)}` : ""}`
      : x.last ? `idle ${since(x.last)}` : "no runs yet";
    return v_flex().id(`rn-${group.machine ?? ""}-${group.team.id}-${m.id}`).w(NAME_W).h(h).flex_none().justify_center().gap(1).pr(10).cursor_pointer()
      .hover((s) => s.opacity(0.8)).tooltip(`${m.name}, ${m.role}: open in Teams`)
      .on_click(() => this.openMember(group.machine, group.team.id, m.id))
      .child(h_flex().items_center().gap(6)
        .child(dot(colorOf(tm, m.color), 8))
        .child(div().text_size(12.5).font_semibold().text_color(tm.foreground).child(m.name))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(tm.dim).child(m.role))
        .child(div().flex_1())
        .when(Boolean(head), (el) => el.child(statusGlyph(head, head === "working" ? 11 : 7))))
      .child(div().pl(14).text_size(10.5).truncate().text_color(x.limit ? tm.muted : x.running ? tm.muted : tm.dim).child(now))
      .when(x.queue.length > 0, (el) => el.child(div().pl(14).text_size(10.5).truncate().text_color(x.pileUp ? tm.done ?? tm.foreground : tm.dim)
        .child(`${x.queue.length} waiting, oldest ${since(x.queue[0].updated)}`)));
  }

  // What a bar says and its waits: { you, limit, tip }. A finished run's are kept.
  barInfo(group, b, key) {
    const t = b.task;
    const id = `${key}|${b.run.id}`;
    const day = new Date().getDate(); // the tooltip's times name the day once it is not today
    const kept = this.done.get(id);
    if (kept && kept.title === t.title && kept.day === day) return kept;
    const you = youSpans(b.run, t.history);
    const limit = limitSpans(b.run);
    const packs = (b.run.context?.compactions ?? []).filter((c) => c.at).length;
    const res = b.run.result;
    const to = res?.to ? member(res.to, ctxOfTask(t))?.name ?? res.to : null;
    const tip = [
      t.title || "Untitled",
      base(boardById(group.machine, t.board)?.folder) ?? "board",
      `${stamp(b.run.started)} to ${b.going ? "now" : stamp(b.run.ended ?? b.end)}`,
      span((b.run.ended ?? Date.now()) - b.run.started),
      res?.action ? (to ? `${res.action} to ${to}` : res.action) : null,
      you.length ? "waited for you" : null,
      packs ? `context compacted ${packs}×` : null,
      b.run.context?.peak ? `context peak ${Math.round(b.run.context.peak / 1000)}k${b.run.context.window ? ` of ${Math.round(b.run.context.window / 1000)}k` : ""}` : null,
      limit.length ? "at a usage limit" : null,
    ].filter(Boolean).join(" · ");
    const info = { title: t.title, day, you, limit, tip };
    if (b.run.ended && Date.now() - b.run.ended > DONE_AFTER) this.done.set(id, info);
    return info;
  }

  // One member's row of bars across the window.
  track(group, x, W, from, h) {
    const tm = theme();
    const ms = this.window.ms;
    const px = (t) => ((t - from) / ms) * W;
    const grid = this.ticks(from).map((t, i) => div().id(`rg-${group.machine ?? ""}-${x.member.id}-${i}`).absolute().top(0).left(px(t)).w(1).h(h)
      .bg(shade(tm.border, new Date(t).getHours() === 0 ? "ff" : "66")));
    const bars = x.bars.map((b) => {
      const t = b.task;
      const key = `${group.machine ?? ""}|${t.id}`;
      const color = colorOf(tm, colorKey(key));
      const x0 = px(b.start);
      // A running bar is at least 8 px, so its pulsing end shows on long windows.
      const w = Math.min(W - x0, Math.max(b.going ? 8 : 3, px(b.end) - x0));
      const lit = this.hover === key;
      const dim = this.hover && !lit;
      const blocked = b.going && (Boolean(t.attention) || runStatus(b.run) === "blocked");
      const at = (v) => Math.min(w, Math.max(0, px(v) - x0));
      const spans = (list) => list.map(([a, z]) => ({ l: at(Math.max(a, from)), r: at(z ?? b.end) })).filter((s) => s.r - s.l > 1);
      const { you, limit, tip } = this.barInfo(group, b, key);
      const waits = spans(you);
      const limits = spans(limit);
      // Where the agent's context was compacted: a tick on the bar.
      const packs = (b.run.context?.compactions ?? []).filter((c) => c.at && c.at >= b.start && c.at <= b.end).map((c) => at(c.at));
      const label = w > 70 ? t.title || "Untitled" : "";
      // Most bars are short and plain: parts they do not have are not built (it adds up over a week's runs).
      const bar = div().id(`rb-${key}-${b.run.id}`).absolute().left(x0).top(PADY + b.lane * LANE).w(w).h(BAR).rounded(4).overflow_hidden().cursor_pointer()
        .bg(tm.background).border_1().border_color(blocked ? tm.blocked : lit ? tm.foreground : color)
        .tooltip(tip)
        .on_hover((over, cx) => {
          if (over) this.hover = key; else if (this.hover === key) this.hover = null;
          cx.notify();
        })
        .on_click(() => this.openTask(t.id))
        .child(div().absolute().top(0).left(0).size_full().bg(shade(color, lit ? "cc" : "88")));
      if (dim) bar.opacity(0.3);
      if (waits.length) bar.children(waits.map((s, i) => div().id(`rbw-${key}-${b.run.id}-${i}`).absolute().top(0).left(s.l).w(s.r - s.l).h_full().child(hatch(shade(tm.blocked, "77")))));
      if (limits.length) bar.children(limits.map((s, i) => div().id(`rbl-${key}-${b.run.id}-${i}`).absolute().top(0).left(s.l).w(s.r - s.l).h_full().child(hatch(shade(tm.muted, "66")))));
      if (packs.length) bar.children(packs.map((x, i) => div().id(`rbc-${key}-${b.run.id}-${i}`).absolute().top(0).left(Math.max(0, x - 1)).w(2).h_full().bg(colorOf(tm, KINDS.compact.color))));
      if (b.going) bar.child(div().absolute().right(0).top(0).w(3).h_full().bg(color).loop("opacity", { from: 0.2, to: 1, period: 1400 }));
      if (label) bar.child(div().absolute().left(5).right(5).top(0).h_full().flex().items_center()
        .child(div().min_w(0).truncate().text_size(10).text_color(tm.foreground).child(label)));
      return bar;
    });
    // A line between the names and the chart: a bar at the window's start is not read as part of the name.
    // The incident under the pointer, as a band over its time on this member's row.
    const inc = this.hoverInc && this.hoverInc.member === x.member.id && this.hoverInc.machine === (group.machine ?? null) ? this.hoverInc : null;
    const band = inc ? [div().id(`rbi-${x.member.id}`).absolute().top(0).h(h).left(Math.max(0, px(inc.start))).w(Math.max(2, Math.min(W, px(inc.end)) - Math.max(0, px(inc.start))))
      .bg(shade(colorOf(tm, KINDS[inc.kind].color), "33")).border_l(1).border_r(1).border_color(colorOf(tm, KINDS[inc.kind].color))] : [];
    return div().id(`rt-${group.machine ?? ""}-${group.team.id}-${x.member.id}`).relative().w(W).h(h).flex_none().border_l(1).border_color(tm.border)
      .children(grid).children(band).children(bars);
  }

  // The Watchdog's row: its name and its sessions, then its working (green) and
  // waiting-for-you (red) times.
  watchName(group, x, h) {
    const tm = theme();
    const m = x.member;
    const now = x.running ? `${x.running} session${x.running === 1 ? "" : "s"} open` : x.last ? `last worked ${since(x.last)} ago` : "no session yet";
    return v_flex().id(`rnw-${group.machine ?? ""}-${group.team.id}`).w(NAME_W).h(h).flex_none().justify_center().gap(1).pr(10).cursor_pointer()
      .hover((st) => st.opacity(0.8)).tooltip(`${m.name}, the board's Watchdog: open in Teams`)
      .on_click(() => this.openMember(group.machine, group.team.id, m.id))
      .child(h_flex().items_center().gap(6)
        .child(dot(colorOf(tm, m.color), 8))
        .child(div().text_size(12.5).font_semibold().text_color(tm.foreground).child(m.name))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(tm.dim).child("Watchdog"))
        .child(div().flex_1())
        .when(x.bars.some((b) => b.going && b.span.state === "working"), (el) => el.child(statusGlyph("working", 11))))
      .child(div().pl(14).text_size(10.5).truncate().text_color(x.running ? tm.muted : tm.dim).child(now));
  }
  watchTrack(group, x, W, from, h) {
    const tm = theme();
    const ms = this.window.ms;
    const px = (t) => ((t - from) / ms) * W;
    const grid = this.ticks(from).map((t, i) => div().id(`rgw-${group.machine ?? ""}-${group.team.id}-${i}`).absolute().top(0).left(px(t)).w(1).h(h)
      .bg(shade(tm.border, new Date(t).getHours() === 0 ? "ff" : "66")));
    const bars = x.bars.map((b, i) => {
      const color = b.span.state === "blocked" ? tm.blocked : tm.working;
      const x0 = px(b.start);
      const w = Math.min(W - x0, Math.max(b.going ? 8 : 3, px(b.end) - x0));
      const board = base(boardById(group.machine, b.board)?.folder) ?? "board";
      const tip = [board, b.span.state === "blocked" ? "waited for you" : "working", `${stamp(b.span.start)} to ${b.going ? "now" : stamp(b.span.end)}`, span((b.span.end ?? Date.now()) - b.span.start)].join(" · ");
      return div().id(`rbw-${group.machine ?? ""}-${b.board}-${b.span.start}-${i}`).absolute().left(x0).top(PADY + b.lane * LANE).w(w).h(BAR).rounded(4).overflow_hidden()
        .bg(tm.background).border_1().border_color(color)
        .tooltip(tip)
        .child(div().absolute().top(0).left(0).size_full().bg(shade(color, "66")))
        .when(b.going, (el) => el.child(div().absolute().right(0).top(0).w(3).h_full().bg(color).loop("opacity", { from: 0.2, to: 1, period: 1400 })))
        .when(w > 60, (el) => el.child(div().absolute().left(5).right(5).top(0).h_full().flex().items_center()
          .child(div().min_w(0).truncate().text_size(10).text_color(tm.foreground).child(b.span.state === "blocked" ? `needs you · ${board}` : board))));
    });
    return div().id(`rtw-${group.machine ?? ""}-${group.team.id}`).relative().w(W).h(h).flex_none().border_l(1).border_color(tm.border)
      .children(grid).children(bars);
  }

  // One task's incidents as last read for this window; null before the first read.
  incidentsFor(t) {
    const kept = this.incs.get(`${t.machine ?? ""}|${t.id}`);
    const mine = kept?.win === this.window.id ? kept : null;
    if (!mine || mine.gen !== statesGen() || Date.now() - mine.at >= INC_KEEP) this.incWant.push(t);
    return mine?.list ?? null;
  }
  // Reads what the last redraw missed; true when all of it is read.
  readIncidents() {
    const now = Date.now();
    while (this.incWant.length && Date.now() - now < INC_BATCH) {
      const t = this.incWant.shift();
      this.incs.set(`${t.machine ?? ""}|${t.id}`, { gen: statesGen(), win: this.window.id, at: now, list: incidentsOf(t, now - this.window.ms, now) });
    }
    return !this.incWant.length;
  }

  // Under the chart: where the team's time went. Totals per kind (a click
  // filters the list), then each incident, newest first.
  incidents(group) {
    const tm = theme();
    const memberOf = (id) => group.team.members.find((m) => m.id === id) ?? null;
    const read = group.tasks.map((t) => this.incidentsFor(t));
    const all = read.flatMap((x) => x ?? []).sort((a, b) => b.start - a.start);
    const sums = totals(all);
    const lost = all.reduce((n, x) => n + x.ms, 0);
    const list = this.kind ? all.filter((x) => x.kind === this.kind) : all;
    const shown = this.allInc ? list : list.slice(0, INC_SHOWN);
    const kc = (kind) => colorOf(tm, KINDS[kind].color);
    const id = `${group.machine ?? ""}-${group.team.id}`;
    const chip = (key, label, on, color, pick) => h_flex().id(`ik-${id}-${key}`).h(24).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_size(11)
      .border_1().border_color(on ? tm.accent : tm.input).bg(on ? tm.selected : tm.raised).hover((st) => st.bg(tm.hover))
      .on_click((_e, cx) => { pick(); this.allInc = false; cx.notify(); })
      .when(Boolean(color), (el) => el.child(dot(color, 7)))
      .child(label);
    return v_flex().gap(6).pt(14)
      .child(h_flex().items_center().gap(8)
        .child(div().text_size(11).font_semibold().text_color(tm.dim).child("INCIDENTS"))
        .child(div().text_size(11).text_color(tm.dim).child(all.length
          ? `${all.length} in this window · ${span(lost)} of waiting in all`
          : read.includes(null) ? "Reading the history…"
          : "None in this window: nothing waited 5 min or more.")))
      .when(all.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6)
        .child(chip("all", `All ${all.length}`, !this.kind, null, () => { this.kind = null; }))
        .children(sums.map((x) => chip(x.kind, `${KINDS[x.kind].label} · ${INSTANT.has(x.kind) ? `${x.count}×` : `${span(x.ms)} (${x.count})`}`,
          this.kind === x.kind, kc(x.kind), () => { this.kind = this.kind === x.kind ? null : x.kind; })))))
      .when(shown.length > 0, (el) => el.child(v_flex().rounded(8).border_1().border_color(tm.border).bg(tm.surface).overflow_hidden()
        .children(shown.map((x, i) => {
          const m = memberOf(x.member);
          const key = `${group.machine ?? ""}|${x.task.id}`;
          const me = { i: `${id}-${x.task.id}-${x.kind}-${x.start}`, machine: group.machine ?? null, member: x.member, start: x.start, end: x.end, kind: x.kind };
          return h_flex().id(`inc-${id}-${i}`).w_full().items_center().gap(10).px(10).py(6).cursor_pointer()
            .when(i > 0, (r) => r.border_t(1).border_color(tm.border))
            .when(this.hoverInc?.i === me.i, (r) => r.bg(tm.hover))
            .on_hover((over, cx) => {
              if (over) { this.hoverInc = me; this.hover = key; }
              else if (this.hoverInc?.i === me.i) { this.hoverInc = null; this.hover = null; }
              cx.notify();
            })
            .on_click(() => this.openTask(x.task.id))
            .child(div().w(72).flex_none().text_size(10.5).text_color(tm.dim).child(stamp(x.start)))
            .child(h_flex().w(150).flex_none().items_center().gap(6).child(dot(kc(x.kind), 7))
              .child(div().min_w(0).truncate().text_size(11.5).text_color(tm.foreground).child(KINDS[x.kind].label)))
            .child(div().w(64).flex_none().text_size(11.5).text_color(INSTANT.has(x.kind) ? tm.dim : tm.foreground).text_right().child(INSTANT.has(x.kind) ? "–" : span(x.ms)))
            .child(h_flex().w(70).flex_none().items_center().gap(5)
              .when(Boolean(m), (r) => r.child(dot(colorOf(tm, m.color), 7)).child(div().text_size(11.5).text_color(tm.muted).child(m.name))))
            .child(v_flex().flex_1().min_w(0)
              .child(div().truncate().text_size(11.5).text_color(tm.foreground).child(x.task.title || "Untitled"))
              .when(Boolean(x.text), (r) => r.child(div().truncate().text_size(10.5).text_color(tm.dim).child(x.text))));
        }))))
      .when(list.length > INC_SHOWN, (el) => el.child(h_flex().id(`inc-more-${id}`).cursor_pointer().text_size(11).text_color(tm.accent)
        .on_click((_e, cx) => { this.allInc = !this.allInc; cx.notify(); })
        .child(this.allInc ? "Show fewer" : `Show all ${list.length}`)));
  }

  // Round times across the window: hours, or midnights for the week.
  ticks(from) {
    const { ms, step } = this.window;
    const tz = new Date(from).getTimezoneOffset() * 60000;
    const out = [];
    for (let t = Math.ceil((from - tz) / step) * step + tz; t <= from + ms; t += step) out.push(t);
    return out;
  }

  axis(from, W) {
    const tm = theme();
    const label = (t) => (this.window.step >= 86400000 || new Date(t).getHours() === 0 ? DAYS[new Date(t).getDay()] : hhmm(t));
    // The rows start 10 px in, past a 1 px border: the labels line up with their grid lines.
    return h_flex().h(18).flex_none().pl(11)
      .child(div().w(NAME_W).flex_none())
      .child(div().relative().w(W).h_full().flex_none()
        .children(this.ticks(from).filter((t) => ((t - from) / this.window.ms) * W < W - 64)
          .map((t, i) => div().id(`ra-${i}`).absolute().top(0).left(((t - from) / this.window.ms) * W + 3).text_size(10).text_color(tm.dim).child(label(t))))
        .child(div().absolute().top(0).right(0).text_size(10).text_color(tm.muted).child("now")));
  }

  render(_cx) {
    const tm = theme();
    const now = Date.now();
    this.incWant = [];
    const from = now - this.window.ms;
    const groups = rosterOf(served(), stateOf, tasks(), (t) => member(t.assignee, ctxOfTask(t)), from, now);
    const many = groups.some((g) => g.machine);
    // Machines with a team but no board with tasks: named, so their members are not taken for the ones shown.
    const quiet = served().filter((m) => (stateOf(m)?.teams ?? []).length && !groups.some((g) => g.machine === m)).map((m) => m ?? "This computer");
    const W = Math.max(160, this.width - 32 - 8 - 10 - 2 - NAME_W); // padding, scrollbar room, row inset, border
    const running = groups.reduce((n, g) => n + g.members.reduce((k, x) => k + x.running, 0), 0);
    const piled = groups.reduce((n, g) => n + g.members.filter((x) => x.pileUp).length, 0);
    return v_flex().id("roster-root").size_full().p(16).bg(tm.canvas).text_color(tm.foreground)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); } })
      .child(titleRow("Team", chips("rw", WINDOWS.map((w) => ({ id: w.id, label: w.label })), this.window.id, (id, cx) => {
        this.window = WINDOWS.find((w) => w.id === id) ?? this.window;
        try { localStorage.setItem("roster.window", id); } catch {}
        cx?.notify?.();
      })))
      .child(h_flex().pt(4).pb(2).gap(12).items_center().text_size(11.5).text_color(tm.dim)
        .child(div().child(`${running} running`))
        .when(piled > 0, (el) => el.child(h_flex().items_center().gap(5).text_color(tm.done ?? tm.foreground).child(dot(tm.done ?? tm.accent, 8))
          .child(`${piled} member${piled === 1 ? " has" : "s have"} work waiting while a teammate is idle`)))
        .child(div().flex_1())
        .child(h_flex().items_center().gap(5).child(div().w(14).h(9).rounded(2).overflow_hidden().relative().child(hatch(shade(tm.blocked, "aa")))).child("waited for you"))
        .child(h_flex().items_center().gap(5).child(div().w(14).h(9).rounded(2).overflow_hidden().relative().child(hatch(shade(tm.muted, "aa")))).child("usage limit")))
      .child(v_flex().id("roster-scroll").flex_1().min_h(0).overflow_y_scrollbar().pr(8)
        .when(!groups.length, (el) => el.child(div().pt(30).text_center().text_size(12).text_color(tm.dim).child("No board with tasks uses a team yet.")))
        .when(this.width > 0, (el) => el.children(groups.map((g) => v_flex()
          .child(section(`${g.team.name}${many ? ` · ${g.machine ?? "this computer"}` : ""}`,
            div().text_size(10.5).text_color(tm.dim).child(`${g.boards} board${g.boards === 1 ? "" : "s"}`)))
          .child(this.axis(from, W))
          .child(v_flex().rounded(8).border_1().border_color(tm.border).bg(tm.surface).overflow_hidden()
            .children(g.members.map((x, i) => {
              // Tall enough for the lanes and for the name column's lines (name, now, waiting).
              const h = Math.max(44, x.lanes * LANE - (LANE - BAR) + PADY * 2, 14 + (x.queue.length ? 3 : 2) * 16);
              return h_flex().id(`rr-${g.machine ?? ""}-${g.team.id}-${x.member.id}`).w_full().items_start().pl(10)
                .when(i > 0, (el) => el.border_t(1).border_color(tm.border))
                .when(x.pileUp, (el) => el.bg(shade(tm.done ?? tm.accent, "14")))
                .child(this.nameCell(g, x, h))
                .child(this.track(g, x, W, from, h));
            }))
            // The Watchdog, under a stronger line: it works for the board, not on tasks.
            .when(Boolean(g.watchdog), (el) => {
              const x = g.watchdog;
              const h = Math.max(44, x.lanes * LANE - (LANE - BAR) + PADY * 2);
              return el.child(h_flex().id(`rrw-${g.machine ?? ""}-${g.team.id}`).w_full().items_start().pl(10).border_t(2).border_color(tm.border)
                .child(this.watchName(g, x, h))
                .child(this.watchTrack(g, x, W, from, h)));
            }))
          .child(this.incidents(g)))))
        .when(quiet.length > 0, (el) => el.child(div().pt(14).text_size(11).text_color(tm.dim).child(
          `${quiet.join(" and ")}: ${quiet.length === 1 ? "its team has" : "their teams have"} no board with tasks, so ${quiet.length === 1 ? "it is" : "they are"} not shown. Each machine has its own team.`))));
  }
}
