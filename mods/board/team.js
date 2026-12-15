// The Teams window: each machine's team library. Pick a machine and a team;
// make, rename, duplicate or delete teams, copy a team to another machine, copy
// a member in from another team, and edit the team's members: which program
// and model each runs, their brief, and who they may hand a task to.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Popover } from "gpui-base";
import { theme, props, closeOverlay, openOverlay, machines } from "herdr";
import { MOD, team, isWatchdog, member, uid, programs, knownNow, programsReady, modelCatalog, catalogNow, catalogAsked, PALETTE, capacityOf, teamsOf, teamById, served, setTeamMembers, teamOp, copyTeam, stateOf, SECRET_NAME, secretAccount, secretStatus, secretSet } from "./state.js";
import { button, tiny, label, field, memberChip, programIcon, chips, section, titleRow, closeButton, colorOf, dot } from "./ui.js";
import { modelState, needsSwitch, pickerItems, day } from "./models.js";
import { MarkdownEditor } from "./mdeditor.js";

// "--a 'b c'" <-> ["--a", "b c"]: plain words, with single or double quotes for spaces.
const splitArgs = (text) => [...(text ?? "").matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((x) => x[1] ?? x[2] ?? x[3]);
const joinArgs = (args) => (args ?? []).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");

// What a new Watchdog is told. The engine adds its limits and the stop on every run.
const WATCHDOG_BRIEF = `## Watchdog

When a task on this board stops for the person, you unblock it. The work then goes on while the person is away.

1. Before you answer, read the stop, the task's PLAN.md, the latest REVIEW.md, any ESCALATION file and the task's history.
2. If the plan, the repository's AGENTS.md or the team's evidence answers the question, decide. Most escalations name a recommended option. If the evidence supports it, take it. If the plan or the rules point to another option, choose that one.
3. With each decision, set a cap for the next review: the Reviewer checks only the scope of your decision. New findings outside it go to the PR body as known limitations or follow-ups.
4. If the choice belongs to the person, ask. Examples: a merge, marking a PR ready, a change of scope, work for another team, infrastructure or credentials.
5. If neither the plan nor the rules answer a design choice, ask too. Put your recommendation in the question.

## Pull requests

When a task is in Review with a pull request, the board wakes you again whenever its review, CI or mergeability changes. Say here what you may do: for example mark it ready and ask for a review, send review comments back to the Builder, or merge it once it is approved and CI is green. Without such a rule, ask the person.
`;

export class TeamsView extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.focusedField = null;
    this.states = null;
    this.dirty = false;
    this.error = "";
    this.info = "";
    this.pick = null; // "copy-in" | "copy-to" | null
    this.machine = props()?.machine ?? null;
    this.teamId = props()?.team ?? teamsOf(this.machine)[0]?.id ?? null;
    this.nameState = InputState.new({ value: teamById(this.machine, this.teamId)?.name ?? "", placeholder: "Team name" });
    this.nameState.on("focus", (_e, cx) => { this.focusedField = "teamName"; cx.notify(); });
    this.nameState.on("blur", (_e, cx) => { if (this.focusedField === "teamName") this.focusedField = null; cx.notify(); });
    this.nameState.on("change", (_e, cx) => cx.notify());
    this.nameState.on("submit", (_e, cx) => { if (this.renamable()) this.rename(cx); });
    const first = member(props()?.id, this.ctx()) ?? team(this.ctx())[0] ?? null;
    this.select(first, cx);
    this.handle.focus();
    this.checkPrograms(cx);
  }

  // What is installed on the team's machine: a member runs there. This machine's
  // list also gives the names and icons while another machine's is asked.
  checkPrograms(cx) {
    const m = this.machine;
    cx.spawn(async (cx) => {
      await Promise.all([programs(null, { fresh: !m }), ...(m ? [programs(m, { fresh: true })] : [])]);
      cx.notify();
      this.fetchCatalogs(cx);
    });
  }
  // The model lists of every program the team uses, on the team's machine:
  // asked again the first time a machine shows in this window.
  fetchCatalogs(cx, extra = []) {
    const m = this.machine;
    this.fresh ??= new Set();
    const fresh = !this.fresh.has(m ?? "");
    this.fresh.add(m ?? "");
    const progs = new Set([...team(this.ctx()).flatMap((x) => [x.program, ...(x.fallbacks ?? []).map((f) => f.program)]), this.current?.program, ...extra].filter(Boolean));
    cx.spawn(async (cx) => {
      for (const p of progs) {
        if (!fresh && catalogAsked(m, p)) continue;
        await modelCatalog(m, p, { fresh });
        if (this.machine === m) cx.notify();
      }
    });
  }
  progName(program) { return this.known().find((p) => p.key === program)?.name ?? program; }
  known() {
    if (programsReady(this.machine)) return knownNow(this.machine);
    return knownNow().map((p) => ({ ...p, installed: false }));
  }

  ctx() { return { machine: this.machine, team: this.teamId }; }

  // Rename only when the field holds a new, nonempty name.
  renamable() {
    const v = this.nameState.value().trim();
    return Boolean(v) && v !== (teamById(this.machine, this.teamId)?.name ?? "");
  }
  rename(cx) { this.op(cx, { op: "team-rename", team: this.teamId, name: this.nameState.value().trim() }); }

  // Shows a team (on a machine): its first member in the form.
  showTeam(machine, teamId, cx) {
    if (this.dirty) { this.error = "Save or discard this member first."; cx.notify(); return; }
    this.machine = machine;
    this.teamId = teamId;
    this.pick = null;
    this.info = "";
    this.nameState.set_value(teamById(machine, teamId)?.name ?? "");
    this.select(team(this.ctx())[0] ?? null, cx);
    this.checkPrograms(cx);
  }

  // A library request; its answer's warnings show under the bar.
  op(cx, body, after) {
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ans = await teamOp(this.machine, body);
        this.info = (ans.warnings ?? []).join(" ");
        after?.(ans);
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // Shows one member in the form; its text states are made here, never in render.
  select(m, cx) {
    this.releaseStates();
    this.current = m ? { ...m, handoffs: [...(m.handoffs ?? [])], secrets: [...(m.secrets ?? [])], fallbacks: (m.fallbacks ?? []).map((f) => ({ ...f, args: [...(f.args ?? [])] })) } : null;
    this.secretSet = {};   // NAME -> true | false | undefined (still asking)
    this.secretEdit = null; // the NAME whose value is being replaced
    this.secretError = "";
    this.dirty = false;
    this.error = "";
    this.picker = null; // "model" | "fbModel": the model picker that is open
    if (!m) { cx?.notify?.(); return; }
    const bind = (state, key) => {
      state.on("change", (_e, cx) => { this.current[key] = state.value(); this.dirty = true; cx.notify(); });
      state.on("focus", (_e, cx) => { this.focusedField = key; cx.notify(); });
      state.on("blur", (_e, cx) => { if (this.focusedField === key) this.focusedField = null; cx.notify(); });
      return state;
    };
    this.states = {
      name: bind(InputState.new({ value: m.name, placeholder: "Name" }), "name"),
      role: bind(InputState.new({ value: m.role, placeholder: "Role, e.g. Reviewer" }), "role"),
      modelCustom: InputState.new({ placeholder: "a model name" }),
      args: bind(InputState.new({ value: joinArgs(m.args), placeholder: "e.g. --permission-mode acceptEdits" }), "argsText"),
      fbModelCustom: InputState.new({ placeholder: "a model name" }),
      fbArgs: bind(InputState.new({ value: joinArgs(m.fallbacks?.[0]?.args), placeholder: "only for the fallback program" }), "fbArgsText"),
      secretName: InputState.new({ placeholder: "NAME, e.g. GITHUB_TOKEN" }),
      secretValue: InputState.new({ placeholder: "value (one line)" }),
      brief: new MarkdownEditor({
        id: `brief-${m.id}`, value: m.brief ?? "", height: 260, placeholder: "Write the brief…",
        onChange: (md) => { if (md !== (this.current.brief ?? "")) { this.current.brief = md; this.dirty = true; } },
        onFocus: (cx) => { this.focusedField = "brief"; cx.notify(); },
        onBlur: (cx) => { if (this.focusedField === "brief") this.focusedField = null; cx.notify(); },
      }),
    };
    this.states.secretValue.set_masked(true);
    for (const which of ["model", "fbModel"]) {
      const st = this.states[`${which}Custom`];
      st.on("focus", (_e, cx) => { this.focusedField = `${which}Custom`; cx.notify(); });
      st.on("blur", (_e, cx) => { if (this.focusedField === `${which}Custom`) this.focusedField = null; cx.notify(); });
      st.on("submit", (_e, cx) => this.useCustom(which, cx));
    }
    for (const k of ["secretName", "secretValue"]) {
      this.states[k].on("focus", (_e, cx) => { this.focusedField = k; cx.notify(); });
      this.states[k].on("blur", (_e, cx) => { if (this.focusedField === k) this.focusedField = null; cx.notify(); });
    }
    this.states.secretValue.on("submit", (_e, cx) => this.storeSecret(cx));
    this.refreshSecrets(cx);
    cx?.notify?.();
  }

  // Which of the member's secrets have a value on the team's machine.
  refreshSecrets(cx) {
    const c = this.current;
    if (!c?.secrets?.length || !cx?.spawn) return;
    const names = [...c.secrets];
    cx.spawn(async (cx) => {
      try {
        const set = await secretStatus(this.machine, names.map((n) => secretAccount(this.teamId, c.id, n)));
        if (this.current?.id !== c.id) return;
        for (const n of names) this.secretSet[n] = Boolean(set[secretAccount(this.teamId, c.id, n)]);
      } catch (e) { this.secretError = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // Stores the typed value: for a new name (added to the member and saved), or
  // a replacement for secretEdit. The field is cleared at once.
  storeSecret(cx) {
    const c = this.current;
    if (!c || this.secretBusy) return;
    if (!team(this.ctx()).some((m) => m.id === c.id)) { this.secretError = "Save the member first."; cx.notify(); return; }
    const name = (this.secretEdit ?? this.states.secretName.value()).trim().toUpperCase();
    const value = this.states.secretValue.value();
    if (!SECRET_NAME.test(name)) { this.secretError = "A name is letters, digits and _, starting with a letter: GITHUB_TOKEN."; cx.notify(); return; }
    if (!this.secretEdit && c.secrets.includes(name)) { this.secretError = `${name} is already there: use Replace.`; cx.notify(); return; }
    this.states.secretValue.set_value("");
    this.secretBusy = true; this.secretError = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await secretSet(this.machine, secretAccount(this.teamId, c.id, name), value);
        this.secretSet[name] = true;
        if (!c.secrets.includes(name)) { this.current.secrets = [...c.secrets, name]; this.dirty = true; this.save(cx); }
        this.states?.secretName.set_value("");
        this.secretEdit = null;
      } catch (e) { this.secretError = String(e?.message ?? e); }
      this.secretBusy = false;
      cx.notify();
    });
  }

  // The secrets part of the form: names with whether a value is set; values never show.
  secretsForm(tm) {
    const c = this.current;
    const rows = c.secrets.map((n) => h_flex().id(`sec-${n}`).items_center().gap(8).py(4)
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_family("JetBrains Mono").text_color(tm.foreground).child(`$${n}`))
      .child(div().text_size(11).text_color(this.secretSet[n] === undefined ? tm.dim : this.secretSet[n] ? tm.working : tm.blocked)
        .child(this.secretSet[n] === undefined ? "…" : this.secretSet[n] ? "•••• set" : "not set"))
      .child(tiny(`sec-edit-${n}`, this.secretSet[n] ? "Replace" : "Set", (_e, cx) => { this.secretEdit = n; this.secretError = ""; this.states.secretValue.set_value(""); this.states.secretValue.focus(); cx.notify(); }))
      .child(tiny(`sec-rm-${n}`, "Remove", (_e, cx) => { this.current.secrets = c.secrets.filter((x) => x !== n); this.dirty = true; if (this.secretEdit === n) this.secretEdit = null; cx.notify(); }, { danger: true })));
    return v_flex()
      .children(rows)
      .child(h_flex().gap(8).pt(4).items_center()
        .child(this.secretEdit
          ? div().w(200).text_size(12).text_color(tm.muted).child(`New value for $${this.secretEdit}`)
          : div().w(200).child(field(this.states.secretName, this.focusedField === "secretName")))
        .child(div().flex_1().child(field(this.states.secretValue, this.focusedField === "secretValue")))
        .child(tiny("sec-store", this.secretBusy ? "Saving…" : this.secretEdit ? "Save value" : "Add", (_e, cx) => this.storeSecret(cx), { disabled: this.secretBusy }))
        .when(Boolean(this.secretEdit), (el) => el.child(tiny("sec-cancel", "Cancel", (_e, cx) => { this.secretEdit = null; this.states.secretValue.set_value(""); cx.notify(); }))))
      .when(Boolean(this.secretError), (el) => el.child(div().pt(4).text_size(11).text_color(tm.blocked).child(this.secretError)))
      .child(div().pt(5).text_size(10.5).text_color(tm.dim).child("Values stay in this machine's Keychain and never show again. The agent gets them as environment variables, and its brief lists only the names. Removing a name deletes its value when you save."));
  }

  releaseStates() {
    for (const s of Object.values(this.states ?? {})) s.release?.();
    this.states = null;
  }

  // Unsaved changes are saved on close. If they cannot be saved, the error
  // shows, and a second close with nothing changed leaves without saving.
  close(cx) {
    const now = JSON.stringify(this.current);
    if (this.dirty && this.leaving !== now) {
      this.save(cx);
      if (this.dirty) { this.leaving = now; this.error += " Close again to leave without saving."; cx.notify(); return; }
    }
    this.releaseStates();
    closeOverlay(props().overlay);
  }

  save(cx) {
    const c = this.current;
    if (!c) return;
    if (!c.name.trim()) { this.error = "Give them a name."; cx.notify(); return; }
    if (team(this.ctx()).some((m) => m.id !== c.id && m.name.trim().toLowerCase() === c.name.trim().toLowerCase())) { this.error = "Another member has that name; hand-offs go by name."; cx.notify(); return; }
    // The fallback program at a usage limit: the first of `fallbacks` (the form edits one).
    const f0 = c.fallbacks?.[0] ?? null;
    const fbProgram = c.fbProgram !== undefined ? c.fbProgram : f0?.program ?? "";
    const fallbacks = fbProgram && fbProgram !== c.program
      ? [{ program: fbProgram, model: (c.fbModel ?? f0?.model ?? "").trim(), args: splitArgs(c.fbArgsText ?? joinArgs(f0?.args)) }, ...(c.fallbacks ?? []).slice(1).filter((f) => f.program !== fbProgram && f.program !== c.program)]
      : [];
    const clean = { ...c, name: c.name.trim(), role: c.role.trim() || "Agent", model: (c.model ?? "").trim(), args: splitArgs(c.argsText ?? joinArgs(c.args)), argsText: undefined, capacity: capacityOf({ capacity: c.capacityText ?? c.capacity }), capacityText: undefined, handoffs: c.handoffs.filter((id) => id !== c.id && team(this.ctx()).some((m) => m.id === id)),
      fallbacks, fbProgram: undefined, fbModel: undefined, fbArgsText: undefined };
    // The Watchdog works for the whole board: no hand-offs, one at a time, no fallback or secrets, Claude Code only.
    // The Watchdog works for the whole board: no hand-offs or secrets; Claude Code or Codex, the other as its fallback.
    const WD = ["claude", "codex"];
    if (isWatchdog(c)) Object.assign(clean, { role: "Watchdog", program: WD.includes(clean.program) ? clean.program : "claude", handoffs: [], capacity: 1, secrets: [],
      fallbacks: (clean.fallbacks ?? []).filter((f) => WD.includes(f.program) && f.program !== clean.program) });
    const list = team(this.ctx());
    this.op(cx, { op: "team-set-members", team: this.teamId, members: list.some((m) => m.id === c.id) ? list.map((m) => (m.id === c.id ? clean : m)) : [...list, clean] });
    this.current = { ...clean };
    this.dirty = false;
    this.error = "";
    cx.notify();
  }

  // The board's Watchdog: one per team, started by the engine when a task stops for the person.
  addWatchdog(cx) {
    const used = new Set(team(this.ctx()).map((m) => m.color));
    const name = team(this.ctx()).some((m) => m.name.toLowerCase() === "wes") ? "Watchdog" : "Wes";
    const m = { id: uid("m"), name, role: "Watchdog", program: "claude", model: "", color: PALETTE.find((c) => !used.has(c)) ?? PALETTE[0], brief: WATCHDOG_BRIEF, handoffs: [], capacity: 1, fallbacks: [], secrets: [] };
    this.select(m, cx);
    this.dirty = true;
  }

  add(cx) {
    const used = new Set(team(this.ctx()).map((m) => m.color));
    const m = { id: uid("m"), name: "", role: "", program: this.known().find((p) => p.installed)?.key ?? "claude", model: "", color: PALETTE.find((c) => !used.has(c)) ?? PALETTE[team(this.ctx()).length % PALETTE.length], brief: "", handoffs: [] };
    this.select(m, cx);
    this.dirty = true;
    this.states.name.focus();
  }

  // ---- models ----

  modelOf(which) {
    const c = this.current;
    return String((which === "model" ? c.model : c.fbModel !== undefined ? c.fbModel : c.fallbacks?.[0]?.model) ?? "").trim();
  }
  setModel(which, id, cx) {
    if (which === "model") this.current.model = id; else this.current.fbModel = id;
    this.picker = null;
    this.dirty = true;
    cx.notify();
  }
  useCustom(which, cx) {
    const v = this.states?.[`${which}Custom`]?.value().trim();
    if (!v) return;
    this.states[`${which}Custom`].set_value("");
    this.setModel(which, v, cx);
  }

  // The model a member (or its fallback) runs, from the program's own list on the team's machine.
  modelPicker(which, program) {
    const tm = theme();
    const value = this.modelOf(which);
    const cat = catalogNow(this.machine, program);
    const others = team(this.ctx()).flatMap((m) => [m.program === program ? m.model : null, ...(m.fallbacks ?? []).filter((f) => f.program === program).map((f) => f.model)]);
    const items = pickerItems(cat, value, others);
    const st = modelState(value, cat);
    const open = this.picker === which;
    const name = value ? st.name ?? value : "Program default";
    const trigger = h_flex().id(`${which}-trigger`).h(32).px(10).gap(8).items_center().rounded(7).border_1()
      .border_color(open ? tm.accent : tm.input).bg(tm.background).cursor_pointer().hover((x) => x.border_color(tm.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(value ? tm.foreground : tm.muted).child(name))
      .when(Boolean(value) && name !== value, (el) => el.child(div().flex_none().text_size(11).font_family("JetBrains Mono").text_color(tm.dim).child(value)))
      .child(svg(`mods/${MOD}/chevron-down.svg`).size(11).flex_none().text_color(tm.dim));
    const option = (id, label, desc, key) => {
      const sel = id === value;
      return h_flex().id(`${which}-opt-${key}`).px(10).py(7).gap(10).items_start().rounded(6).cursor_pointer()
        .when(sel, (el) => el.bg(tm.selected)).when(!sel, (el) => el.hover((x) => x.bg(tm.hover)))
        .on_click((_e, cx) => this.setModel(which, id, cx))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(8).items_center()
            .child(div().text_size(12.5).font_medium().text_color(tm.foreground).child(label))
            .when(Boolean(id) && label !== id, (el) => el.child(div().text_size(10.5).font_family("JetBrains Mono").text_color(tm.dim).child(id))))
          .when(Boolean(desc), (el) => el.child(div().text_size(11).text_color(tm.dim).child(desc))))
        .child(div().w(14).flex_none().text_size(12).text_color(tm.accent).child(sel ? "✓" : ""));
    };
    const busy = !catalogAsked(this.machine, program);
    const content = v_flex().w(440).p(6).gap(2).rounded(10).border_1().border_color(tm.border).bg(tm.popover).shadow_lg()
      .child(v_flex().id(`${which}-list`).max_h(300).overflow_y_scrollbar().gap(1)
        .child(option("", "Program default", `${this.progName(program)} picks its model.`, "default"))
        .children(items.map((it, i) => option(it.id, it.name, it.description, i)))
        .when(busy, (el) => el.child(div().px(10).py(7).text_size(11).text_color(tm.dim).child(`Asking ${this.progName(program)} on ${this.machine ?? "this computer"} for its models…`))))
      .child(v_flex().gap(5).px(6).pt(8).pb(4).mt(2).border_t(1).border_color(tm.border)
        .child(div().text_size(10.5).text_color(tm.dim).child(cat?.kind === "full" ? "Another model name:" : `Any name ${this.progName(program)} accepts as --model:`))
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().child(field(this.states[`${which}Custom`], this.focusedField === `${which}Custom`)))
          .child(tiny(`${which}-use`, "Use", (_e, cx) => this.useCustom(which, cx)))));
    return Popover.new(`${which}-picker`).anchor("top_left").open(open)
      .on_open_change((o, cx) => { if (!o) this.pickerClosedAt = Date.now(); this.picker = o ? which : null; cx.notify(); })
      .trigger(trigger).content(content);
  }

  // Under a picker: a model that retires or is gone, with the switch; else what the list is.
  modelNotice(which, program) {
    const tm = theme();
    const value = this.modelOf(which);
    const cat = catalogNow(this.machine, program);
    const st = modelState(value, cat);
    const where = this.machine ?? "this computer";
    const line = (color, text) => div().text_size(11).text_color(color).child(text);
    const sw = st.to ? tiny(`${which}-switch`, `Switch to ${st.toName}`, (_e, cx) => this.setModel(which, st.to, cx)) : null;
    if (st.kind === "retiring" || st.kind === "retired") {
      const when = st.at ? `${st.kind === "retired" ? "retired on" : "retires on"} ${day(st.at)}` : "is being retired";
      return h_flex().pt(5).gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11).text_color(st.kind === "retired" ? tm.blocked : tm.ansi3 ?? tm.done).child(`${st.name} ${when}.${st.to ? "" : " Pick another model."}`))
        .when(Boolean(sw), (el) => el.child(sw));
    }
    if (st.kind === "missing") return v_flex().pt(5).child(line(tm.blocked, `${this.progName(program)} on ${where} does not offer ${value}. A run with it fails: pick another model.`));
    if (!catalogAsked(this.machine, program)) return v_flex().pt(5).child(line(tm.dim, `Asking ${this.progName(program)} on ${where} for its models…`));
    if (cat?.kind === "aliases") return v_flex().pt(5).child(line(tm.dim, "Short names like opus always use the newest model. A full name stays on one version."));
    const asks = program === "codex" || program === "claude";
    if (!cat) return v_flex().pt(5).child(line(tm.dim, asks ? `Could not read ${this.progName(program)}'s model list on ${where}. Type a model name.` : `Herdr cannot list ${this.progName(program)}'s models. Type the name it accepts as --model.`));
    return v_flex().pt(5).child(line(tm.dim, `The models ${this.progName(program)} offers on ${where}.`));
  }

  // A member's models that retire or are gone on the team's machine.
  issues(m) {
    const out = [];
    const s = modelState(m.model, catalogNow(this.machine, m.program));
    if (needsSwitch(s)) out.push(s);
    for (const f of m.fallbacks ?? []) { const t = modelState(f.model, catalogNow(this.machine, f.program)); if (needsSwitch(t)) out.push(t); }
    return out;
  }
  // Every retiring model on the team to its replacement, in one change.
  switchAll(cx) {
    if (this.dirty) { this.error = "Save or discard this member first."; cx.notify(); return; }
    const swap = (model, program) => { const s = modelState(model, catalogNow(this.machine, program)); return (s.kind === "retiring" || s.kind === "retired") && s.to ? s.to : model; };
    const list = team(this.ctx()).map((m) => ({ ...m, model: swap(m.model, m.program), fallbacks: (m.fallbacks ?? []).map((f) => ({ ...f, model: swap(f.model, f.program) })) }));
    const cur = this.current?.id;
    this.op(cx, { op: "team-set-members", team: this.teamId, members: list });
    this.select(list.find((m) => m.id === cur) ?? list[0] ?? null, cx);
  }

  // − n +, for tasks at once. A saved value above the usual range stays.
  capacityStepper() {
    const tm = theme();
    const n = capacityOf(this.current);
    const max = Math.max(10, n);
    const set = (v) => (_e, cx) => { this.current.capacity = v; this.dirty = true; cx.notify(); };
    const btn = (id, text, v, off) => div().id(id).w(28).h(28).flex().items_center().justify_center().text_size(15).text_color(off ? tm.dim : tm.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((x) => x.bg(tm.hover)).on_click(set(v))).child(text);
    return h_flex().flex_none().items_center().rounded(7).border_1().border_color(tm.input).bg(tm.background).overflow_hidden()
      .child(btn("cap-dec", "−", n - 1, n <= 1))
      .child(div().w(34).text_center().text_size(12.5).font_medium().text_color(tm.foreground).child(String(n)))
      .child(btn("cap-inc", "+", n + 1, n >= max));
  }

  // Back to the member as saved; a new member that was never saved goes away.
  undo(cx) {
    const list = team(this.ctx());
    const saved = list.find((m) => m.id === this.current?.id);
    this.select(saved ?? list[0] ?? null, cx);
  }

  remove(cx) {
    const c = this.current;
    if (!c) return;
    this.op(cx, { op: "team-set-members", team: this.teamId, members: team(this.ctx()).filter((m) => m.id !== c.id).map((m) => ({ ...m, handoffs: (m.handoffs ?? []).filter((id) => id !== c.id) })) });
    this.select(team(this.ctx()).find((m) => m.id !== c.id) ?? null, cx);
  }

  // The program to go on with when the first one hits its usage limit: at the
  // next start, and in the middle of a run (the board hands the work over).
  fallbackForm(c, known, tm) {
    const fb = c.fbProgram !== undefined ? c.fbProgram : c.fallbacks?.[0]?.program ?? "";
    const items = [
      { id: "", label: "None: wait for the reset" },
      ...known.filter((p) => p.key !== c.program && (p.installed || p.key === fb)).map((p) => ({ id: p.key, label: p.name, icon: programIcon(p, 12) })),
      ...(fb && fb !== c.program && !known.some((p) => p.key === fb) ? [{ id: fb, label: fb }] : []),
    ];
    const on = fb && fb !== c.program;
    // Folded by default: one line that says what is set; click to edit.
    const model = c.fbModel !== undefined ? c.fbModel.trim() : c.fallbacks?.[0]?.model ?? "";
    const name = known.find((p) => p.key === fb)?.name ?? fb;
    const summary = on ? `go on with ${name}${model ? ` · ${model}` : ""}` : "wait for the reset";
    const head = h_flex().id("fb-toggle").mt(12).gap(6).items_center().cursor_pointer().rounded(5).py(3)
      .hover((st) => st.bg(tm.hover))
      .on_click((_e, cx) => { this.fbOpen = !this.fbOpen; cx.notify(); })
      .child(svg(`mods/${MOD}/${this.fbOpen ? "chevron-down" : "chevron-right"}.svg`).size(11).flex_none().text_color(tm.dim))
      .child(div().text_size(11.5).font_medium().text_color(tm.muted).child("At a usage limit"))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(tm.dim).child(summary));
    if (!this.fbOpen) return v_flex().child(head);
    return v_flex()
      .child(head)
      .child(v_flex().pt(8).pl(17).pb(4)
      .child(chips("fb", items, on ? fb : "", (id, cx) => { if (id !== fb) { const f0 = team(this.ctx()).find((m) => m.id === c.id)?.fallbacks?.[0]; this.current.fbModel = f0?.program === id ? f0.model ?? "" : ""; } this.current.fbProgram = id; this.dirty = true; this.fetchCatalogs(cx, [id]); cx.notify(); }))
      .child(div().pt(3).text_size(10.5).text_color(tm.dim).child(on
        ? "New starts use it while the first program is at its limit. A run that hits the limit moves to it when the reset is further away than the machine's setting (Machine…); the new session gets a handover of the old one."
        : "The member waits until the limit resets."))
      .when(Boolean(on), (el) => el
        .child(label("Fallback model"))
        .child(this.modelPicker("fbModel", fb))
        .child(this.modelNotice("fbModel", fb))
        .child(label("Fallback extra arguments"))
        .child(field(this.states.fbArgs, this.focusedField === "fbArgsText"))));
  }

  // The bar above the editor: machines, their teams, and what to do with the team.
  library(cx) {
    const tm = theme();
    const machinesNow = served();
    const teams = teamsOf(this.machine);
    const cur = teamById(this.machine, this.teamId);
    const others = machinesNow.filter((m) => m !== this.machine && stateOf(m));
    const otherMembers = teams.filter((t) => t.id !== this.teamId).flatMap((t) => t.members.map((m) => ({ id: `${t.id}:${m.id}`, label: `${m.name} · ${t.name}`, color: m.color })));
    const usedBy = (stateOf(this.machine)?.boards ?? []).filter((b) => b.team === this.teamId).length;
    return v_flex().gap(8).pt(6).pb(10).border_b(1).border_color(tm.border)
      .child(h_flex().items_center().gap(8)
        .child(div().w(70).text_size(11).font_semibold().text_color(tm.dim).child("MACHINE"))
        .child(chips("mc", machinesNow.map((m) => ({ id: m ?? "", label: m ?? "This computer" })), this.machine ?? "", (id, cx) => this.showTeam(id || null, teamsOf(id || null)[0]?.id ?? null, cx))))
      .child(h_flex().items_center().gap(8)
        .child(div().w(70).text_size(11).font_semibold().text_color(tm.dim).child("TEAM"))
        .child(teams.length ? chips("tc", teams.map((t) => ({ id: t.id, label: `${t.name} (${t.members.length})` })), this.teamId ?? "", (id, cx) => this.showTeam(this.machine, id, cx)) : div().text_size(12).text_color(tm.dim).child(stateOf(this.machine) ? "No teams yet." : "The board engine there has not answered."))
        .child(tiny("team-new", "+ New team", (_e, cx) => this.op(cx, { op: "team-create", name: "New team" }, (a) => { this.teamId = a.team; this.nameState.set_value(a.name); this.select(null, cx); }))))
      .when(Boolean(cur), (el) => el.child(h_flex().items_center().gap(8)
        .child(div().w(70))
        .child(div().w(200).child(field(this.nameState, this.focusedField === "teamName", { h: 28 })))
        .child(tiny("team-rename", "Rename", (_e, cx) => this.rename(cx), { disabled: !this.renamable() }))
        .child(tiny("team-dup", "Duplicate", (_e, cx) => this.op(cx, { op: "team-duplicate", team: this.teamId }, (a) => { this.teamId = a.team; this.nameState.set_value(a.name); })))
        .child(tiny("team-copy-in", "Copy a member in…", (_e, cx) => { this.pick = this.pick === "copy-in" ? null : "copy-in"; cx.notify(); }, { disabled: !otherMembers.length }))
        .child(tiny("team-copy-to", "Copy to machine…", (_e, cx) => { this.pick = this.pick === "copy-to" ? null : "copy-to"; cx.notify(); }, { disabled: !others.length }))
        .child(div().flex_1())
        .child(div().id("team-boards").text_size(10.5).text_color(tm.dim).cursor_pointer().hover((st) => st.text_color(tm.foreground))
          .on_click(() => openOverlay({ mod: MOD, kind: "dialog", width: 760, height: 620, props: { view: "boards", machine: this.machine, team: this.teamId } }))
          .child(usedBy ? `${usedBy} board${usedBy === 1 ? " uses" : "s use"} it ›` : "no board uses it"))
        .child(tiny("team-delete", "Delete", (_e, cx) => this.op(cx, { op: "team-delete", team: this.teamId }, () => { this.teamId = teamsOf(this.machine).find((t) => t.id !== this.teamId)?.id ?? null; this.select(null, cx); }), { danger: true, disabled: usedBy > 0 }))))
      .when(this.pick === "copy-in", (el) => el.child(h_flex().gap(8).items_center().child(div().w(70).text_size(11).text_color(tm.dim).child("copy in"))
        .child(chips("ci", otherMembers, "", (id, cx) => { const [team, mem] = id.split(":"); this.pick = null; this.op(cx, { op: "team-copy-member", team: this.teamId, from: { team, member: mem } }); }))))
      .when(this.pick === "copy-to", (el) => el.child(h_flex().gap(8).items_center().child(div().w(70).text_size(11).text_color(tm.dim).child("copy to"))
        .child(chips("ct", others.map((m) => ({ id: m ?? "", label: m ?? "This computer" })), "", (id, cx) => {
          this.pick = null; this.error = ""; cx.notify();
          cx.spawn(async (cx) => {
            try { const a = await copyTeam(this.machine, this.teamId, id || null); this.info = `Copied to ${id || "this computer"} as ${a.name}. ${(a.warnings ?? []).join(" ")}`; }
            catch (e) { this.error = String(e?.message ?? e); }
            cx.notify();
          });
        }))))
      .when(Boolean(this.info), (el) => el.child(div().text_size(11.5).text_color(tm.muted).child(this.info)));
  }

  render(cx) {
    const tm = theme();
    const list = team(this.ctx());
    const c = this.current;
    const known = this.known();
    const where = this.machine ?? "this computer";
    const progItems = [
      ...known.filter((p) => p.installed || p.key === c?.program).map((p) => ({ id: p.key, label: p.name, icon: programIcon(p, 12) })),
      ...(c && !known.some((p) => p.key === c.program) ? [{ id: c.program, label: c.program }] : []),
    ];
    const row = (m) => {
      const on = c?.id === m.id;
      const prog = known.find((p) => p.key === m.program);
      const bad = this.issues(m);
      const worst = bad.some((x) => x.kind !== "retiring") ? tm.blocked : tm.ansi3 ?? tm.done;
      return h_flex().id(`tm-${m.id}`).h(40).px(10).gap(8).items_center().rounded(7).cursor_pointer().flex_none()
        .when(on, (el) => el.bg(tm.selected)).when(!on, (el) => el.hover((s) => s.bg(tm.hover)))
        .on_click((_e, cx) => this.select(m, cx))
        .when(bad.length > 0, (el) => el.tooltip(bad.map((x) => (x.kind === "missing" ? "A model is not offered on this machine." : `${x.name} ${x.kind === "retired" ? "retired" : "retires"}${x.at ? ` ${day(x.at)}` : ""}.`)).join(" ")))
        .child(dot(colorOf(tm, m.color), 9))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).font_medium().text_color(tm.foreground).child(m.name))
          .child(div().truncate().text_size(10.5).text_color(tm.dim).child(`${m.role}${prog ? ` · ${prog.name}` : ` · ${m.program}`}${m.model ? ` · ${m.model}` : ""}${m.fallbacks?.length ? ` → ${m.fallbacks.map((f) => known.find((p) => p.key === f.program)?.name ?? f.program).join(" → ")}` : ""}`)))
        .when(bad.length > 0, (el) => el.child(div().flex_none().size(7).rounded_full().bg(worst)))
        .when(Boolean(prog), (el) => el.child(programIcon(prog, 13)));
    };
    const switchable = list.filter((m) => this.issues(m).some((x) => x.to)).length;
    const left = v_flex().w(240).h_full().flex_none().gap(4).pr(14).border_r(1).border_color(tm.border)
      .child(h_flex().items_center().pb(6).child(div().flex_1().text_size(11).font_semibold().text_color(tm.dim).child("TEAM")).child(tiny("add", "+ Add", (_e, cx) => this.add(cx))))
      .when(switchable > 0, (el) => el.child(v_flex().gap(6).p(10).mb(6).rounded(8).border_1().border_color(tm.ansi3 ?? tm.done).bg(tm.surface)
        .child(div().text_size(11.5).text_color(tm.foreground).child(`${switchable} ${switchable === 1 ? "member uses a model" : "members use models"} that ${switchable === 1 ? "retires" : "retire"} soon.`))
        .child(tiny("switch-all", "Switch to the replacements", (_e, cx) => this.switchAll(cx)))))
      .child(v_flex().id("team-list").flex_1().min_h(0).gap(2).overflow_y_scrollbar().children(list.filter((m) => !isWatchdog(m)).map(row))
        .when(c && !isWatchdog(c) && !list.some((m) => m.id === c.id), (el) => el.child(row(c)))
        .child(h_flex().items_center().pt(12).pb(4).child(div().flex_1().text_size(11).font_semibold().text_color(tm.dim).child("WATCHDOG"))
          .when(!list.some(isWatchdog) && !(c && isWatchdog(c)), (el) => el.child(tiny("add-watchdog", "+ Add", (_e, cx) => this.addWatchdog(cx)))))
        .children(list.filter(isWatchdog).map(row))
        .when(c && isWatchdog(c) && !list.some((m) => m.id === c.id), (el) => el.child(row(c)))
        .when(!list.some(isWatchdog) && !(c && isWatchdog(c)), (el) => el.child(div().px(10).text_size(10.5).text_color(tm.dim).child("Unblocks tasks that stop for you, while you are away."))));
    const others = c ? list.filter((m) => m.id !== c.id && !isWatchdog(m)) : [];
    const wd = Boolean(c && isWatchdog(c));
    const form = !c
      ? div().flex_1().p(20).text_size(12.5).text_color(tm.dim).child("Pick a member, or add one.")
      : v_flex().flex_1().h_full().min_w(0).pl(16)
          .child(v_flex().id("team-form").flex_1().min_h(0).overflow_y_scrollbar().pr(10)
            .child(h_flex().gap(10)
              .child(v_flex().flex_1().child(label("Name")).child(field(this.states.name, this.focusedField === "name")))
              .child(v_flex().flex_1().child(label("Role")).child(wd
                ? div().py(6).text_size(12.5).text_color(tm.muted).child("Watchdog")
                : field(this.states.role, this.focusedField === "role"))))
            .when(wd, (el) => el.child(div().pt(6).text_size(11.5).text_color(tm.dim).child("One session per board, in the background: it watches the board and unblocks it for you. Click it on the board to see it.")))
            .child(h_flex().pt(10).gap(10).items_center()
              .child(div().text_size(11).text_color(tm.dim).child("Color"))
              .child(h_flex().gap(6).children(PALETTE.map((name) => div().id(`cl-${name}`).w(18).h(18).rounded_full().bg(colorOf(tm, name)).cursor_pointer()
                .border_2().border_color(c.color === name ? tm.foreground : tm.popover)
                .on_click((_e, cx) => { this.current.color = name; this.dirty = true; cx.notify(); })))))
            .child(section(`Runs on ${where}`))
            .child(div().pb(5).text_size(11).text_color(tm.dim).child("Program"))
            .when(wd, (el) => el.child(chips("pgw", progItems.filter((p) => ["claude", "codex"].includes(p.id)), c.program, (id, cx) => { if (id !== c.program) { const saved = list.find((m) => m.id === c.id); this.current.model = saved?.program === id ? saved.model ?? "" : ""; } this.current.program = id; this.dirty = true; this.fetchCatalogs(cx, [id]); cx.notify(); })))
            .when(!wd, (el) => el.child(progItems.length ? chips("pg", progItems, c.program, (id, cx) => { if (id !== c.program) { const saved = list.find((m) => m.id === c.id); this.current.model = saved?.program === id ? saved.model ?? "" : ""; } this.current.program = id; this.dirty = true; this.fetchCatalogs(cx, [id]); cx.notify(); }) : div().text_size(12).text_color(tm.dim).child(`Looking for installed agents on ${where}…`)))
            .when(!wd, (el) => el.child(div().pt(4).text_size(10.5).text_color(tm.dim).child(programsReady(this.machine) ? `Agents installed on ${where}. Install another one there and reopen Teams to see it.` : `Checking which agents are installed on ${where}…`)))
            .child(label("Model"))
            .child(this.modelPicker("model", c.program))
            .child(this.modelNotice("model", c.program))
            .child(label("Extra arguments"))
            .child(field(this.states.args, this.focusedField === "argsText"))
            .child(div().pt(4).text_size(10.5).text_color(tm.dim).child("Added after the model on every start."))
            .when(!wd, (el) => el.child(h_flex().pt(14).gap(20).items_center()
              .child(v_flex().min_w(0).gap(2)
                .child(div().text_size(12).font_medium().text_color(tm.foreground).child("Tasks at once"))
                .child(div().text_size(10.5).text_color(tm.dim).child("With worktrees, each task has its own checkout.")))
              .child(this.capacityStepper())))
            .child(this.fallbackForm(c, known, tm))
            .when(!wd, (el) => el.child(section("Hand-offs"))
            .child(div().pb(6).text_size(11).text_color(tm.dim).child(`Who ${c.name.trim() || "this member"} may pass a task to when done.`))
            .child(others.length
              ? chips("ho", others.map((m) => ({ id: m.id, label: `${m.name} · ${m.role}`, color: m.color })), c.handoffs, (id, cx) => {
                  const h = this.current.handoffs;
                  this.current.handoffs = h.includes(id) ? h.filter((x) => x !== id) : [...h, id];
                  this.dirty = true; cx.notify();
                }, { multi: true })
              : div().text_size(12).text_color(tm.dim).child("Nobody else on the team yet."))
            .child(section("Secrets"))
            .child(this.secretsForm(tm)))
            .child(section("Brief"))
            .child(this.states.brief.render(cx, { focused: this.focusedField === "brief" }))
            .child(div().pt(5).pb(8).text_size(10.5).text_color(tm.dim).child(wd ? "How it should decide, what it may do with pull requests (merge, reviewers, tests), and when it should ask you. The board adds the event and the task on every run." : !(c.brief ?? "").trim()
              ? "What this member does, how, and when to hand off. Markdown; the preview shows it rendered."
              : "cmd-b, cmd-i, cmd-e, cmd-k format the selection. The agent reads it at the top of brief.md, so use ## or deeper.")))
          .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(tm.blocked).child(this.error)))
          .child(h_flex().pt(12).gap(8).items_center()
            .child(button("remove", "Remove", (_e, cx) => this.remove(cx), { danger: true }))
            .child(div().flex_1())
            .when(this.dirty, (el) => el.child(div().text_size(11).text_color(tm.dim).child("unsaved changes"))
              .child(button("undo", "Undo changes", (_e, cx) => this.undo(cx))))
            .child(button("save", "Save", (_e, cx) => this.save(cx), { primary: true, disabled: !this.dirty })));
    return v_flex().id("team-view").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        // Escape in an open model picker closes only the picker.
        // The popover may close itself before this sees the key: a picker that
        // closed a moment ago took this Escape too.
        if (this.picker || Date.now() - (this.pickerClosedAt ?? 0) < 150) { this.picker = null; cx.notify(); return; }
        this.close(cx);
      })
      .size_full().p(18).bg(tm.popover).text_color(tm.foreground).text_size(12.5)
      .child(titleRow("Teams", h_flex().items_center().gap(8).child(closeButton("close", (_e, cx) => this.close(cx))).child(button("done", "Done", (_e, cx) => this.close(cx)))))
      .child(this.library(cx))
      .child(h_flex().flex_1().min_h(0).pt(10).child(left).child(form));
  }
}
