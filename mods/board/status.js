// The board status bar: one thin row for a layout block,
// { "mod": "board", "props": { "view": "status" } }.
// Left: the Watch list's counts for every board on every machine; a click opens
// the Watch list. Right: each machine's last hour of load, its memory pressure,
// browser slots, and whether new starts are paused; a click opens its settings.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, openOverlay, readTextFile, window as win } from "herdr";
import { MOD, served, stateOf } from "./state.js";
import { statusGlyph, dot } from "./ui.js";
import { watchBuckets } from "./watch.js";
import { buckets } from "./machine.js";

const BARS = 30;                 // the last hour in 2-minute bars
const PRESSURE = { 1: "normal", 2: "warning", 4: "critical" };
const PROGRAM_NAMES = { claude: "Claude", codex: "Codex" };

// buckets() gives 120 half-minute columns; the bar shows the max of each 4.
const bars = (cols) => Array.from({ length: BARS }, (_, i) => {
  const part = cols.slice(i * 4, i * 4 + 4).filter((v) => v != null);
  return part.length ? Math.max(...part) : null;
});

export class StatusView extends View {
  init(_props, cx) {
    this.data = {};   // machine key -> machine.json
    // The engine writes machine.json about every 10 s; the bar needs less.
    // Skipped while the window is hidden; the next tick after it shows reads again.
    const read = (cx) => cx.spawn(async (cx) => {
      if (this.reading || win()?.visible === false) return;
      this.reading = true;
      let changed = false;
      for (const m of served()) {
        const home = stateOf(m)?.home;
        if (!home) continue;
        try {
          const d = JSON.parse(await readTextFile(`${home}/machine.json`, { on: m }));
          if (d?.at !== this.data[m ?? ""]?.at) { this.data[m ?? ""] = d; changed = true; }
        } catch {}
      }
      this.reading = false;
      if (changed) cx.notify();
    });
    cx.timer.after(50, read);
    cx.timer.every(30000, read);
  }

  counts(tm) {
    const b = watchBuckets();
    const n = (id) => b[id].length;
    const item = (glyph, text, color) => h_flex().items_center().gap(5).text_color(color).child(glyph).child(text);
    const parts = [
      n("needs") && item(dot(tm.blocked, 7), `${n("needs")} need${n("needs") === 1 ? "s" : ""} you`, tm.blocked),
      n("working") && item(statusGlyph("working", 9), `${n("working")} working`, tm.working),
      n("paused") && item(statusGlyph("limited", 7), `${n("paused")} paused`, tm.muted),
      n("queued") && item(statusGlyph("idle", 7), `${n("queued")} waiting`, tm.muted),
      n("review") && item(dot(tm.accent, 7), `${n("review")} in review`, tm.muted),
      n("done") && item(statusGlyph("done", 7), `${n("done")} done today`, tm.dim),
    ].filter(Boolean);
    return h_flex().id("status-watch").h_full().px(12).gap(14).items_center().cursor_pointer()
      .hover((s) => s.bg(tm.hover))
      .on_click(() => openOverlay({ mod: MOD, kind: "dialog", width: 760, height: 680, props: { view: "watch" } }))
      .when(!parts.length, (el) => el.child(div().child("No agents running, nothing waiting")))
      .children(parts);
  }

  machine(m, d, tm) {
    const key = m ?? "";
    const name = m ?? "this Mac";
    const open = () => openOverlay({ mod: MOD, kind: "dialog", width: 860, height: 700, props: { view: "machine", machine: m } });
    const el = h_flex().id(`status-m-${key}`).h_full().px(10).gap(8).items_center().cursor_pointer()
      .hover((s) => s.bg(tm.hover)).on_click(open)
      .child(div().text_color(tm.muted).child(name));
    if (!d) return el.child(div().child("…"));
    // Load per core, scaled so the pause line (gateLoad) sits at 3/4 of the height.
    const gate = Number(d.settings?.gateLoad ?? 1.5) * 100;
    const top = gate > 0 ? gate / 0.75 : 200;
    const H = 14;
    const load = bars(buckets(d.samples).load);
    const spark = h_flex().h(H).items_end().gap(1).children(load.map((v) =>
      div().w(2).h(v == null ? 1 : Math.max(1, Math.min(H, Math.round((v / top) * H))))
        .bg(v == null ? tm.border : gate > 0 && v >= gate ? tm.blocked : tm.accent)));
    const lpc = d.now?.load1 != null && d.ncpu ? (d.now.load1 / d.ncpu).toFixed(2) : null;
    const p = Number(d.now?.pressure ?? 1);
    const pColor = p >= 4 ? tm.blocked : p >= 2 ? tm.working : tm.dim;
    const slots = Math.max(1, Number(d.settings?.heavySlots) || 1);
    const held = (d.slots ?? []).length;
    const limits = Object.entries(d.limitGates ?? {}).filter(([, g]) => g.until + 300000 > Date.now());
    return el
      .child(spark)
      .when(lpc != null, (e) => e.child(div().child(lpc)))
      .child(h_flex().items_center().gap(4).text_color(pColor).child(dot(pColor, 6)).child(`mem ${PRESSURE[p] ?? p}`))
      .child(div().text_color(held >= slots ? tm.working : tm.dim).child(`browsers ${held}/${slots}`))
      .when(Boolean(d.gate), (e) => e.child(div().text_color(tm.blocked).child("starts paused")))
      .children(limits.map(([prog, g]) => div().text_color(tm.working).child(`${PROGRAM_NAMES[prog] ?? prog} limit until ${g.text}`)));
  }

  render(_cx) {
    const tm = theme();
    return h_flex().id("board-status").size_full().items_center().text_size(11).bg(tm.chrome).text_color(tm.dim)
      .child(this.counts(tm))
      .child(div().flex_1())
      .children(served().map((m) => this.machine(m, this.data[m ?? ""], tm)));
  }
}
