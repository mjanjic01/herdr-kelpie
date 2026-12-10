// The Machine window: one machine's last hour (load per core, memory pressure,
// swap), its load gate and browser slots right now, and the machine settings
// that decide them. The engine writes machine.json about every 10 s; this view
// reads it only while it is open, and redraws only when a new sample arrived.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Slider, SliderTrack, SliderIndicator, SliderThumb, SliderState } from "gpui-base";
import { theme, props, closeOverlay, openOverlay, readTextFile } from "herdr";
import { MOD, served, stateOf, request } from "./state.js";
import { osOf, osNow } from "./platform.js";
import { button, tiny, label, field, chips, section, titleRow, closeButton } from "./ui.js";

const COLS = 120;          // one column per 30 s
const SPAN = 3600000;      // the last hour
const ROW_H = 54;
const PROGRAM_NAMES = { claude: "Claude Code", codex: "Codex" };
const PRESSURE = [{ id: "0", label: "Off" }, { id: "2", label: "Warning" }, { id: "4", label: "Critical" }];
const RUNS = [2, 99];
// Time presets, in minutes. A saved value that is not one of them shows as one more choice.
const CLEANUP = [0, 15, 30, 60, 240, 1440];
const HANDOFF = [0, 3, 5, 15, 30, 60];
const SWITCH = [0, 15, 30, 60, 120, 300];
const minutes = (m, zero) => (m === 0 ? zero : m % 1440 === 0 ? `${m / 1440} d` : m % 60 === 0 ? `${m / 60} h` : `${m} min`);

// Theme colors are #rrggbb: add an alpha for shading.
const alpha = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
const hhmm = (ms) => (ms ? new Date(ms).toTimeString().slice(0, 5) : "?");

// Samples into COLS buckets of 30 s ending now: the max of each, null when empty.
export function buckets(s, now = Date.now()) {
  const out = { load: [], pressure: [], swap: [], gate: [] };
  for (const k of Object.keys(out)) out[k] = new Array(COLS).fill(null);
  if (!s?.t?.length) return out;
  const start = now - SPAN;
  const step = SPAN / COLS;
  s.t.forEach((t, i) => {
    const b = Math.floor((t - start) / step);
    if (b < 0 || b >= COLS) return;
    for (const k of Object.keys(out)) {
      const v = s[k]?.[i];
      if (v != null && (out[k][b] == null || v > out[k][b])) out[k][b] = v;
    }
  });
  return out;
}

export class MachineView extends View {
  init(_props, cx) {
    this.machine = props()?.machine ?? null;
    this.data = {};   // machine -> machine.json
    this.error = "";
    this.busy = false;
    this.focused = null;
    this.makeStates();
    // Read from a timer: a load spawned straight from a dialog's init never finishes.
    const read = (cx) => cx.spawn(async (cx) => {
      if (this.reading) return;
      this.reading = true;
      const m = this.machine;
      // The system decides the swap hint: macOS keeps swap in use, Linux swaps under pressure.
      if (!osNow(m)) { try { await osOf(m); cx.notify(); } catch {} }
      try {
        const home = stateOf(m)?.home;
        if (home) {
          const d = JSON.parse(await readTextFile(`${home}/machine.json`, { on: m }));
          if (d?.at !== this.data[m ?? ""]?.at) { this.data[m ?? ""] = d; cx.notify(); }
        }
      } catch {}
      this.reading = false;
    });
    cx.timer.after(40, read);
    cx.timer.every(10000, read);
    this.read = read;
  }

  // The form's values, filled from the machine's engine settings. Sliders and
  // choices write straight into this.vals; the runs field is text.
  makeStates() {
    this.releaseStates();
    const s = stateOf(this.machine)?.settings ?? {};
    this.vals = {
      niceness: Number(s.niceness ?? 10),
      slots: Number(s.heavySlots ?? 1),
      load: Number(s.gateLoad ?? 1.5),
      pressure: Number(s.gatePressure ?? 2),
      swap: Math.round(Number(s.gateSwap ?? 0) * 100),
      runs: Number(s.maxRuns ?? 20),
      cleanup: Number(s.cleanupDone ?? 30),
      handoff: Number(s.closeHandoff ?? 15),
      switch: Number(s.limitSwitch ?? 30),
      autopilot: s.autopilot !== false,
      tabs: s.openTabs === true,
    };
    this.base = { ...this.vals };
    const slider = (key, min, max, step, round = (v) => v) => {
      const st = SliderState.new({ min, max, step, value: Math.min(max, Math.max(min, this.vals[key])) });
      st.on("change", (v, cx) => { this.vals[key] = round(Number(v)); cx.notify(); });
      return st;
    };
    this.sliders = {
      niceness: slider("niceness", 0, 19, 1, Math.round),
      // The load slider goes to 3× cores, or further when a larger value is saved.
      load: slider("load", 0, Math.max(3, Math.ceil(this.vals.load)), 0.1, (v) => Math.round(v * 10) / 10),
      swap: slider("swap", 0, 100, 5, Math.round),
    };
    this.runs = InputState.new({ value: String(this.vals.runs), placeholder: "20" });
    this.runs.on("focus", (_e, cx) => { this.focused = "runs"; cx.notify(); });
    this.runs.on("blur", (_e, cx) => { if (this.focused === "runs") this.focused = null; cx.notify(); });
    this.runs.on("change", (_e, cx) => { const n = Number(this.runs.value().trim()); this.vals.runs = this.runs.value().trim() === "" ? NaN : n; cx.notify(); });
  }
  releaseStates() {
    for (const st of Object.values(this.sliders ?? {})) st.release?.();
    this.runs?.release?.();
  }

  changed(key) { return this.vals[key] !== this.base[key]; }
  dirty() { return Object.keys(this.vals).some((k) => this.changed(k)); }
  runsBad() { const n = this.vals.runs; return !Number.isInteger(n) || n < RUNS[0] || n > RUNS[1]; }
  setVal(key, v, cx) {
    this.vals[key] = v;
    if (key === "runs") this.runs.set_value(String(v));
    this.sliders[key]?.set_value(Math.min(this.sliders[key].max_value(), Math.max(this.sliders[key].min_value(), v)));
    cx.notify();
  }
  revert(cx) {
    for (const k of Object.keys(this.vals)) this.setVal(k, this.base[k], cx);
    this.error = "";
  }

  pick(machine, cx) {
    this.machine = machine;
    this.error = "";
    this.makeStates();
    cx.notify();
    this.read(cx);
  }

  close() {
    this.releaseStates();
    closeOverlay(props().overlay);
  }

  save(cx) {
    const v = this.vals;
    const settings = {
      niceness: v.niceness, heavySlots: v.slots, gateLoad: v.load, gatePressure: v.pressure,
      gateSwap: v.swap / 100, maxRuns: v.runs, cleanupDone: v.cleanup, closeHandoff: v.handoff, limitSwitch: v.switch,
      autopilot: v.autopilot, openTabs: v.tabs,
    };
    this.busy = true; this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try { await request(this.machine, { op: "set-settings", settings }); this.saved = Date.now(); this.base = { ...this.vals }; }
      catch (e) { this.error = String(e?.message ?? e); }
      this.busy = false;
      cx.notify();
    });
  }

  // One graph row: columns of values, an optional threshold line, gate shading.
  row(id, name, now, cols, gate, opts) {
    const tm = theme();
    const { max, color, line } = opts;
    const bar = (v, i) => {
      const shade = gate[i] ? alpha(tm.blocked, "2e") : null;
      const col = div().id(`${id}-${i}`).flex_1().h_full().flex().flex_col().justify_end().when(Boolean(shade), (el) => el.bg(shade));
      if (v == null) return col;
      if (opts.band) return col.child(div().w_full().h_full().bg(color(v)));
      const h = Math.max(1, Math.min(ROW_H, Math.round((ROW_H * v) / max)));
      return col.child(div().w_full().h(h).bg(color(v)));
    };
    return h_flex().gap(10).items_center()
      .child(v_flex().w(120).flex_none()
        .child(div().text_size(11.5).text_color(tm.muted).child(name))
        .child(div().text_size(13).font_medium().text_color(tm.foreground).child(now)))
      .child(div().id(`${id}-plot`).flex_1().h(ROW_H).relative().rounded(4).bg(tm.surface).overflow_hidden()
        .child(h_flex().size_full().gap(1).children(cols.map(bar)))
        .when(line != null && line > 0 && line <= max, (el) => el.child(
          div().absolute().left(0).right(0).bottom(Math.round((ROW_H * line) / max)).h(1).bg(alpha(tm.blocked, "cc")))));
  }

  graph(d) {
    const tm = theme();
    const s = d?.settings ?? {};
    const b = buckets(d?.samples);
    const n = d?.now ?? {};
    const lpc = n.load1 != null && d?.ncpu ? n.load1 / d.ncpu : null;
    const gateLine = s.gateLoad > 0 ? s.gateLoad * 100 : null;
    const loadMax = Math.max(200, (gateLine ?? 0) * 1.25, ...b.load.filter((v) => v != null));
    // Green, amber, red: the theme's ANSI green and yellow read as such in every theme.
    const pLevel = (v) => (v >= 4 ? tm.blocked : v >= 2 ? (tm.ansi3 ?? tm.done) : (tm.ansi2 ?? tm.working));
    const pWord = (v) => (v == null ? "?" : v >= 4 ? "critical" : v >= 2 ? "warning" : "normal");
    const swapPct = n.swapTotal > 0 ? Math.round((100 * n.swapUsed) / n.swapTotal) : 0;
    return v_flex().gap(8)
      .child(this.row("ld", "Load per core", lpc == null ? "?" : `${lpc.toFixed(2)} (${(n.load1 ?? 0).toFixed(1)} on ${d.ncpu})`,
        b.load, b.gate, { max: loadMax, line: gateLine, color: (v) => (gateLine && v > gateLine ? tm.blocked : alpha(tm.accent, "cc")) }))
      .child(this.row("mp", "Memory pressure", pWord(n.pressure), b.pressure, b.gate, { band: true, max: 1, color: pLevel }))
      .child(this.row("sw", "Swap used", `${swapPct}%`, b.swap, b.gate,
        { max: 100, line: s.gateSwap > 0 ? s.gateSwap * 100 : null, color: (v) => (s.gateSwap > 0 && v > s.gateSwap * 100 ? tm.blocked : alpha(tm.muted, "99")) }))
      .child(h_flex().pl(130).text_size(10.5).text_color(tm.dim)
        .child(div().flex_1().child("-60m")).child(div().flex_1().text_center().child("-30m")).child(div().flex_1().text_right().child("now")))
      .child(div().pl(130).text_size(10.5).text_color(tm.dim).child("Red line: the pause limit. Red shading: new starts were paused."));
  }

  status(d) {
    const tm = theme();
    const g = d?.gate;
    const open = (id) => openOverlay({ mod: MOD, kind: "dialog", width: 700, height: 740, props: { view: "task", id } });
    const slots = Math.max(1, Number(d?.settings?.heavySlots) || 1);
    const held = d?.slots ?? [];
    return v_flex().gap(4)
      .child(div().text_size(12.5).text_color(g ? tm.blocked : (tm.ansi2 ?? tm.working))
        .child(g ? `New starts paused: ${g.detail} since ${hhmm(g.since)}.` : "New agents can start."))
      .children(Object.entries(d?.limitGates ?? (d?.limitGate ? { claude: d.limitGate } : {})).filter(([, g]) => g.until + 300000 > Date.now()).map(([p, g]) =>
        div().text_size(12).text_color(tm.muted).child(`${PROGRAM_NAMES[p] ?? p} is at its usage limit until ${g.text}: members with a fallback use it, the others wait.`)))
      .children(Array.from({ length: slots }, (_, i) => {
        const h = held.find((x) => x.slot === `slot-${i + 1}`) ?? (i === 0 && held.length && !held.some((x) => /^slot-\d+$/.test(x.slot)) ? held[0] : null);
        const row = h_flex().id(`slot-${i}`).gap(8).items_center().text_size(12)
          .child(div().w(110).text_color(tm.muted).child(`Browser slot ${i + 1}`));
        if (!h) return row.child(div().text_color(tm.dim).child("free"));
        return row.child(div().flex_1().min_w(0).truncate().text_color(tm.foreground).when(Boolean(h.task), (el) => el.cursor_pointer().on_click(() => open(h.task)))
          .child(`${h.title ?? h.task ?? "a job outside any task"}${h.since ? ` · since ${hhmm(h.since)}` : ""}`));
      }))
      .when((d?.waiting ?? []).length > 0, (el) => el.child(div().pt(4).text_size(11.5).text_color(tm.muted).child("Waiting:"))
        .children(d.waiting.map((w, i) => h_flex().id(`wait-${i}`).gap(8).text_size(12).cursor_pointer().on_click(() => w.task && open(w.task))
          .child(div().w(110).text_color(tm.dim).child(w.why === "slot" ? "for a slot" : "for the pause"))
          .child(div().flex_1().min_w(0).truncate().text_color(tm.foreground).child(w.title ?? w.task ?? "?")))));
  }

  // One setting: its name, its value now and what it does; a wide control goes below.
  setting(key, title, hint, { readout = null, inline = null, below = null } = {}) {
    const tm = theme();
    return v_flex().id(`set-${key}`).gap(4).px(14).py(12)
      .child(h_flex().gap(10).items_center().min_h(24)
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().text_size(12.5).font_medium().text_color(tm.foreground).child(title))
          .when(this.changed(key), (el) => el.child(div().size(6).rounded_full().bg(tm.accent))))
        .when(readout != null, (el) => el.child(div().flex_none().text_size(12.5).font_medium().text_color(tm.accent).child(readout)))
        .when(Boolean(inline), (el) => el.child(inline)))
      .child(div().text_size(11).text_color(tm.dim).child(hint))
      .when(Boolean(below), (el) => el.child(div().pt(6).child(below)));
  }

  group(title, note, rows) {
    const tm = theme();
    return v_flex().rounded(10).border_1().border_color(tm.border).bg(tm.surface).overflow_hidden()
      .child(v_flex().px(14).pt(12).pb(2).gap(2)
        .child(div().text_size(12).font_semibold().text_color(tm.foreground).child(title))
        .when(Boolean(note), (el) => el.child(div().text_size(11).text_color(tm.dim).child(note))))
      .children(rows.map((r, i) => (i ? r.border_t(1).border_color(tm.border) : r)));
  }

  // An on/off switch for a true/false setting.
  toggle(key) {
    const tm = theme();
    const on = Boolean(this.vals[key]);
    return div().id(`tg-${key}`).flex_none().w(34).h(18).rounded_full().p(2).cursor_pointer().bg(on ? tm.accent : tm.input)
      .on_click((_e, cx) => this.setVal(key, !on, cx))
      .child(div().w(14).h(14).rounded_full().bg(tm.background).when(on, (el) => el.ml_auto()));
  }

  // A slider with the words for its two ends under it.
  slider(key, low, high) {
    const tm = theme();
    const st = this.sliders[key];
    return v_flex().gap(2)
      .child(Slider.new(st).child(SliderTrack.new(st).flex().items_center().h(22).w_full().cursor_pointer().child(
        SliderIndicator.new(st).relative().w_full().h(4).rounded(2).bg(tm.input)
          .range_style((fill) => fill.rounded(2).bg(tm.accent))
          .child(SliderThumb.new(st).id(`thumb-${key}`).size(16).rounded(8).bg(tm.foreground).border_2().border_color(tm.accent).ml(-8).mt(-6)))))
      .child(h_flex().justify_between().text_size(10.5).text_color(tm.dim).child(low).child(high));
  }

  // A row of choices; `items` are { id, label }. The value now is added when it is not one of them.
  choices(key, items) {
    const tm = theme();
    const on = this.vals[key];
    const list = items.some((it) => it.id === on) ? items : [...items, { id: on, label: String(on) }].sort((a, b) => a.id - b.id);
    return h_flex().w_full().p(2).gap(2).rounded(8).bg(tm.background).border_1().border_color(tm.input).children(list.map((it) => {
      const sel = on === it.id;
      return h_flex().id(`${key}-${it.id}`).flex_1().h(26).justify_center().items_center().rounded(6).text_size(11.5).cursor_pointer()
        .when(sel, (el) => el.bg(tm.selected).text_color(tm.foreground).font_medium())
        .when(!sel, (el) => el.text_color(tm.muted).hover((st) => st.bg(tm.hover).text_color(tm.foreground)))
        .on_click((_e, cx) => this.setVal(key, it.id, cx))
        .child(it.label);
    }));
  }

  // − value +, for a count.
  stepper(key, [lo, hi]) {
    const tm = theme();
    const bad = this.runsBad();
    const step = (d) => (_e, cx) => { const n = Number.isFinite(this.vals[key]) ? this.vals[key] : this.base[key]; this.setVal(key, Math.min(hi, Math.max(lo, Math.round(n) + d)), cx); };
    const btn = (id, text, fn, off) => div().id(id).w(28).h(30).flex().items_center().justify_center().text_size(15).text_color(off ? tm.dim : tm.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((st) => st.bg(tm.hover)).on_click(fn)).child(text);
    return h_flex().flex_none().items_center().rounded(7).border_1().border_color(bad ? tm.blocked : this.focused === key ? tm.accent : tm.input).bg(tm.background).overflow_hidden()
      .child(btn(`${key}-dec`, "−", step(-1), this.vals[key] <= lo))
      .child(div().w(44).child(field(this.runs, false).border_0().rounded(0).bg(tm.background).px(4).text_center()))
      .child(btn(`${key}-inc`, "+", step(1), this.vals[key] >= hi));
  }

  settingsForm(d) {
    const v = this.vals;
    const n = d?.now ?? {};
    const lpc = n.load1 != null && d?.ncpu ? (n.load1 / d.ncpu).toFixed(2) : null;
    const swapNow = n.swapTotal > 0 ? Math.round((100 * n.swapUsed) / n.swapTotal) : null;
    const os = osNow(this.machine);
    const swapHint = n.swapTotal === 0 ? "This machine has no swap, so this never pauses."
      : `${swapNow != null ? `Now ${swapNow}%. ` : ""}${os === "darwin" ? "macOS keeps swap in use, so keep this off or high."
        : os === "linux" ? "Linux swaps when memory runs short, so a low limit pauses early."
        : "Some systems keep swap in use, so start high."}`;
    const nice = v.niceness === 0 ? "Normal" : v.niceness >= 19 ? "Lowest" : `Lower (${v.niceness})`;
    return h_flex().gap(12).items_start()
      .child(v_flex().flex_1().min_w(0).gap(12)
        .child(this.group("Task agents", "These apply to agents started for tasks. Agents you start yourself are not affected.", [
          this.setting("autopilot", "Autopilot", v.autopilot ? "A hand-off starts the next member at once." : "Each hand-off waits until you press Start.",
            { inline: this.toggle("autopilot") }),
          this.setting("tabs", "Tabs", v.tabs ? "Each run opens a tab in its task's space." : "Runs stay in the background; Peek or open them from the task.",
            { inline: this.toggle("tabs") }),
          this.setting("niceness", "Priority", "Agents and everything they start run at this priority, so your own work stays fast.",
            { readout: nice, below: this.slider("niceness", "Normal", "Lowest") }),
          this.setting("runs", "Runs per task", this.runsBad() ? `Use a whole number from ${RUNS[0]} to ${RUNS[1]}.` : "After this many finished runs, a task waits for you.",
            { inline: this.stepper("runs", RUNS) }),
          this.setting("handoff", "Close handed-off sessions", "An agent that handed the task on, or was stopped, closes after sitting idle this long. Each one holds a few hundred MB.",
            { below: this.choices("handoff", HANDOFF.map((m) => ({ id: m, label: minutes(m, "Never") }))) }),
          this.setting("cleanup", "Close finished sessions", "An agent that finished the task stays open for questions until the task sits in Review or Done this long.",
            { below: this.choices("cleanup", CLEANUP.map((m) => ({ id: m, label: minutes(m, "Never") }))) }),
          this.setting("switch", "Switch at a usage limit", "Move to the fallback program when the reset is further away than this. Codex runs always move.",
            { below: this.choices("switch", SWITCH.map((m) => ({ id: m, label: minutes(m, "Always") }))) }),
        ])))
      .child(v_flex().flex_1().min_w(0).gap(12)
        .child(this.group("Pause new starts", "New agents wait while any of these is true. Running agents go on.", [
          this.setting("load", "Load per core above", lpc != null ? `Now ${lpc}.` : "The load average divided by the cores.",
            { readout: v.load > 0 ? `${v.load.toFixed(1)}×` : "Off", below: this.slider("load", "Off", `${this.sliders.load.max_value()}×`) }),
          this.setting("pressure", "Memory pressure at", "Or worse.",
            { below: this.choices("pressure", PRESSURE.map((it) => ({ id: Number(it.id), label: it.label }))) }),
          this.setting("swap", "Swap used above", swapHint,
            { readout: v.swap > 0 ? `${v.swap}%` : "Off", below: this.slider("swap", "Off", "100%") }),
        ]))
        .child(this.group("Browsers", null, [
          this.setting("slots", "Browser slots", "Browser and end-to-end test runs at the same time.",
            { below: this.choices("slots", [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ id: k, label: String(k) }))) }),
        ])));
  }

  render(cx) {
    const tm = theme();
    const machines = served().filter((m) => stateOf(m));
    const d = this.data[this.machine ?? ""];
    const dirty = this.dirty();
    const bad = this.runsBad();
    return v_flex().id("machine-root").size_full().p(20).bg(tm.popover).text_color(tm.foreground)
      .child(titleRow("Machine", closeButton("machine-close", () => this.close())))
      .child(h_flex().pt(8).gap(10).items_center()
        .child(div().w(70).text_size(11).text_color(tm.dim).child("MACHINE"))
        .child(chips("mc", machines.map((m) => ({ id: m ?? "", label: m ?? "This computer" })), this.machine ?? "", (id, cx) => this.pick(id || null, cx))))
      .child(v_flex().id("machine-scroll").flex_1().min_h(0).overflow_y_scrollbar().pr(14)
        .child(section("Last hour", d ? div().text_size(10.5).text_color(tm.dim).child(`updated ${hhmm(d.at)}`) : null))
        .child(d ? this.graph(d) : div().text_size(12).text_color(tm.dim).child("Waiting for the engine's first sample (about 10 seconds)…"))
        .child(section("Now"))
        .child(d ? this.status(d) : div())
        .child(section("Settings"))
        .child(this.settingsForm(d)))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(tm.blocked).child(this.error)))
      .child(h_flex().pt(12).gap(8).items_center()
        .child(div().flex_1().text_size(11.5).text_color(dirty ? tm.muted : tm.dim)
          .child(bad ? "Fix the marked value to save." : dirty ? "Unsaved changes." : this.saved ? `Saved at ${hhmm(this.saved)}.` : ""))
        .when(dirty && !this.busy, (el) => el.child(button("machine-revert", "Revert", (_e, cx) => this.revert(cx))))
        .child(button("machine-done", "Close", () => this.close()))
        .child(button("machine-save", this.busy ? "Saving…" : "Save", (_e, cx) => this.save(cx), { primary: true, disabled: this.busy || !dirty || bad || !stateOf(this.machine) })));
  }
}
