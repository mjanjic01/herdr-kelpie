// The board's Watchdog: a team member (role "Watchdog") that works for the whole
// board, never on a task. Its engine keeps one long session of it per board, in
// the background (no tab), and sends it what happens on the board as
// "[board event]" messages (engine.mjs, watchPass()). When it asks something,
// the board shows "<name> needs you".
//
// The board's header shows it as a pill: a click peeks at its session (the peek
// can keep it as a tab) or starts a stopped one; the switch turns it on or off.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, notify } from "herdr";
import { MOD, boardOfSpace, stateOf, watchdogOf, boardSettings, setBoardSettings, watcherOf, watchSessionOp } from "./state.js";
import { dot, colorOf } from "./ui.js";

// The watchdog of a space's board and its session.
export function watchStatus(space) {
  const b = boardOfSpace(space);
  const ctx = b ? { machine: b.machine, board: b.id } : null;
  const wd = ctx ? watchdogOf(ctx) : null;
  if (!wd) return null;
  const w = watcherOf(b.machine, b.id);
  const raw = stateOf(b.machine)?.watchers?.[b.id]?.terminal ?? null;
  const st = raw ? stateOf(b.machine)?.live?.[raw]?.status ?? null : null;
  const off = boardSettings(space).watchdog !== true; // off unless the board turns it on
  // It waits for the person: a dialog in its session, or a question it told the board about (watch-ask).
  const asking = !off && !w?.stopped && w?.terminal ? w?.asking ?? null : null;
  const state = off ? "off" : w?.stopped ? "stopped" : !w?.terminal ? "starting" : st === "blocked" || asking ? "blocked" : st === "working" ? "working" : st ? "idle" : "starting";
  const queued = w?.queue?.length ?? 0;
  const failed = state === "stopped" && /^could not start/.test(w?.stopped?.why ?? "");
  const text = { off: "off", stopped: failed ? "could not start" : "stopped", starting: "starting", working: "working", blocked: "needs you", idle: "watching" }[state];
  return { wd, machine: b.machine, board: b.id, w, state, text, off, queued, failed, asking };
}

const fail = (title, e) => notify({ title, body: String(e?.message ?? e).slice(0, 200), level: "error", timeout: 8000 });

// What the pill says when hovered.
function tipOf(s) {
  const n = s.queued ? ` ${s.queued} board event${s.queued === 1 ? "" : "s"} wait until it is idle.` : "";
  if (s.state === "off") return `${s.wd.name}, the board's Watchdog, is off for this board. Turn it on with the switch.`;
  if (s.state === "stopped") return s.failed ? `${s.wd.name} could not start: ${s.w.stopped.why.replace(/^could not start: /, "")}. Click to try again.` : `${s.wd.name}'s session is closed. Click to start it.`;
  if (s.state === "starting") return `${s.wd.name}'s session is starting.`;
  if (s.state === "blocked") return `${s.wd.name} asks you${s.asking ? `: ${s.asking.question}` : " something"}. Click to see its session and answer there.${n}`;
  return `${s.wd.name} watches this board (${s.state === "working" ? "working now" : "idle"}). Click to see its session.${n}`;
}

// The header's pill and switch. Click: peek at the session, or start a stopped session.
export function watchPill(space, tm) {
  const s = watchStatus(space);
  if (!s) return null;
  const color = s.state === "working" ? tm.working : s.state === "blocked" || s.failed ? tm.blocked : tm.dim;
  const live = s.state === "working" || s.state === "idle" || s.state === "blocked";
  const click = (_e, cx) => {
    if (live && s.w?.terminal) run("terminal.peek", { terminal: s.w.terminal });
    else if (s.state === "stopped") cx.spawn(async () => { try { const a = await watchSessionOp(s.machine, s.board, "start"); if (a?.ok === false) throw new Error(a.error); } catch (e) { fail("Watchdog", e); } });
  };
  const flip = (_e, cx) => {
    cx.stop_propagation();
    cx.spawn(async () => { try { await setBoardSettings(space, { watchdog: s.off }); } catch (e) { fail("Watchdog", e); } });
  };
  const on = !s.off;
  return h_flex().id("watchdog-pill").items_center().gap(7).pl(8).pr(5).h(26).rounded(13).flex_none()
    .border_1().border_color(s.state === "blocked" ? tm.blocked : tm.border).bg(tm.surface)
    .child(h_flex().id("watchdog-open").items_center().gap(6).cursor_pointer().hover((st) => st.opacity(0.75))
      .tooltip(tipOf(s))
      .on_click(click)
      .child(s.state === "working" ? svg(`mods/${MOD}/spinner.svg`).size(11).text_color(color).spin(900)
        : dot(s.state === "blocked" || s.failed ? tm.blocked : on && s.state !== "stopped" ? colorOf(tm, s.wd.color) : tm.border, 8))
      .child(div().text_size(11.5).font_medium().text_color(on ? tm.foreground : tm.dim).child(s.wd.name))
      .child(div().text_size(11).text_color(color).child(s.text)))
    // The board's Watchdog switch (board setting `watchdog`), drawn like the board menu's switches.
    .child(div().id("watchdog-switch").flex_none().w(26).h(14).rounded_full().p(2).cursor_pointer()
      .tooltip(on ? "Turn the watchdog off for this board" : "Turn the watchdog on for this board")
      .bg(on ? tm.accent : tm.input).on_click(flip)
      .child(div().w(10).h(10).rounded_full().bg(tm.background).when(on, (el) => el.ml_auto())));
}
