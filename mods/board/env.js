// A board's environment: the setup command each new task worktree runs before
// its agent starts, notes about this machine that go into every brief, and the
// person's standing answers ("Decisions the person already made" in briefs).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState, Textarea } from "gpui-base";
import { theme, props, closeOverlay, spaces } from "herdr";
import { boardOfSpace, boardSettings, setBoardSettings, stateOf } from "./state.js";
import { button, label, field, titleRow, closeButton } from "./ui.js";

export class EnvView extends View {
  init(_props, cx) {
    const space = this.space();
    const b = boardOfSpace(space);
    const defaults = stateOf(b?.machine ?? space?.machine ?? null)?.boardDefaults ?? {};
    const s = { ...defaults, ...boardSettings(space) };
    this.setup = InputState.new({ value: s.setup ?? "", placeholder: "e.g. npm ci" });
    this.notes = TextareaState.new({ value: s.envNotes ?? "", placeholder: "What every agent on this board should know about this machine" });
    this.answers = TextareaState.new({ value: s.standing ?? "", placeholder: "e.g. Review deployment box: always tick it." });
    this.workers = Math.max(1, Math.floor(Number(s.workers) || 4));
    this.base = { setup: this.setup.value(), notes: this.notes.value(), answers: this.answers.value(), workers: this.workers };
    this.focused = null;
    for (const [k, st] of Object.entries({ setup: this.setup, notes: this.notes, answers: this.answers })) {
      st.on("focus", (_e, cx) => { this.focused = k; cx.notify(); });
      st.on("blur", (_e, cx) => { if (this.focused === k) this.focused = null; cx.notify(); });
      st.on("change", (_e, cx) => cx.notify());
    }
    this.error = "";
    this.busy = false;
  }

  space() {
    const id = props()?.space;
    return spaces().find((s) => s.id === id) ?? null;
  }
  ctx() { const b = boardOfSpace(this.space()); return b ? { machine: b.machine, board: b.id } : null; }

  close() {
    for (const st of [this.setup, this.notes, this.answers]) st.release?.();
    closeOverlay(props().overlay);
  }

  save(cx) {
    this.busy = true; this.error = "";
    cx.notify();
    const patch = { setup: this.setup.value().trim(), envNotes: this.notes.value().trim(), standing: this.answers.value().trim(), workers: this.workers };
    cx.spawn(async (cx) => {
      try { await setBoardSettings(this.space(), patch); this.busy = false; this.close(); }
      catch (e) { this.busy = false; this.error = String(e?.message ?? e); cx.notify(); }
    });
  }

  dirty() {
    return this.setup.value() !== this.base.setup || this.notes.value() !== this.base.notes || this.answers.value() !== this.base.answers || this.workers !== this.base.workers;
  }
  undo(cx) {
    this.setup.set_value(this.base.setup);
    this.notes.set_value(this.base.notes);
    this.answers.set_value(this.base.answers);
    this.workers = this.base.workers;
    this.error = "";
    cx.notify();
  }

  // One setting: its title and what it does, then its control.
  setting(title, hint, control) {
    const tm = theme();
    return v_flex().gap(3).pt(16)
      .child(div().text_size(12.5).font_medium().text_color(tm.foreground).child(title))
      .child(div().pb(4).text_size(11).text_color(tm.dim).child(hint))
      .child(control);
  }

  // − n +, for browsers per test run. A saved value above the usual range stays.
  stepper() {
    const tm = theme();
    const n = this.workers;
    const max = Math.max(16, n);
    const set = (v) => (_e, cx) => { this.workers = v; cx.notify(); };
    const btn = (id, text, v, off) => div().id(id).w(28).h(28).flex().items_center().justify_center().text_size(15).text_color(off ? tm.dim : tm.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((x) => x.bg(tm.hover)).on_click(set(v))).child(text);
    return h_flex().flex_none().items_center().rounded(7).border_1().border_color(tm.input).bg(tm.background).overflow_hidden()
      .child(btn("w-dec", "−", n - 1, n <= 1))
      .child(div().w(34).text_center().text_size(12.5).font_medium().text_color(tm.foreground).child(String(n)))
      .child(btn("w-inc", "+", n + 1, n >= max));
  }

  render(cx) {
    const tm = theme();
    const b = boardOfSpace(this.space());
    const dirty = this.dirty();
    const area = (st, key, h) => div().h(h).p(8).rounded(7).border_1().border_color(this.focused === key ? tm.accent : tm.input).bg(tm.background)
      .child(Textarea.new(st).size_full().text_size(12.5).text_color(tm.foreground));
    return v_flex().id("env-root").size_full().p(20).bg(tm.popover).text_color(tm.foreground)
      .child(titleRow("Board setup and notes", closeButton("env-close", () => this.close())))
      .child(h_flex().pt(4).gap(6).min_w(0).text_size(11.5).text_color(tm.dim)
        .child(div().flex_none().child(b ? (b.machine ?? "This computer") : "The board's engine has not answered yet."))
        .when(Boolean(b), (el) => el.child(div().flex_none().child("·")).child(div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).child(b.folder))))
      .child(div().pt(10).text_size(12).text_color(tm.muted).child("Settings for every task on this board: this repository on this machine. Every agent on the board gets them on top of its team brief, so put here what is true for this codebase, not for one role."))
      .child(v_flex().id("env-scroll").flex_1().min_h(0).overflow_y_scrollbar().pr(10)
        .child(this.setting("Setup command", "Runs in each new task worktree before its agent starts. Its output goes to setup.log in the task folder.",
          field(this.setup, this.focused === "setup").font_family("JetBrains Mono")))
        .child(this.setting("Notes about this machine", "Every agent on this board reads these in its brief.", area(this.notes, "notes", 140)))
        .child(this.setting("Standing answers", "Decisions agents follow without asking you.", area(this.answers, "answers", 140)))
        .child(h_flex().pt(18).gap(20).items_center()
          .child(v_flex().gap(3)
            .child(div().text_size(12.5).font_medium().text_color(tm.foreground).child("Browsers per test run"))
            .child(div().text_size(11).text_color(tm.dim).child("How many browsers one end-to-end test run may open at once.")))
          .child(this.stepper())))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(tm.blocked).child(this.error)))
      .child(h_flex().pt(12).gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(tm.dim).child(dirty ? "Unsaved changes." : ""))
        .when(dirty && !this.busy, (el) => el.child(button("env-undo", "Undo changes", (_e, cx) => this.undo(cx))))
        .child(button("env-cancel", "Cancel", () => this.close()))
        .child(button("env-save", this.busy ? "Saving…" : "Save", (_e, cx) => this.save(cx), { primary: true, disabled: this.busy || !b || !dirty })));
  }
}
