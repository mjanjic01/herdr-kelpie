// The Herdr board: tasks on a kanban board, worked on by a team of preconfigured
// agents that hand tasks on to each other. One mod, several views:
//   (no view)       the board itself (a window from mod.open, or a tab pane)
//   view: "task"    one task: new (no id), or its details and actions
//   view: "team"    the team editor
//   view: "machine" a machine's last hour, gate, slots and settings
//   view: "boards"  every board on every machine: where it is open, its folder
//   view: "files"   a task's folder: file tree and preview
//   view: "watch"   every board's tasks that need the person or run an agent, by urgency
//   view: "roster"  every team a board uses: what each member runs, what waits for them
//   view: "status"  a one-row bar of the watch counts, for a layout block
import { View, div } from "gpui-kit";
import { props } from "herdr";
import { Board } from "./board.js";
import { within, loadStates, statesReady, statesGen, lead, poll, keepEngines, uid } from "./state.js";
import { TaskView } from "./task.js";
import { TeamsView } from "./team.js";
import { EnvView } from "./env.js";
import { MachineView } from "./machine.js";
import { BoardsView } from "./boards.js";
import { FilesView } from "./files.js";
import { WatchView } from "./watch.js";
import { RosterView } from "./roster.js";
import { StatusView } from "./status.js";

const VIEWS = { task: TaskView, team: TeamsView, teams: TeamsView, env: EnvView, machine: MachineView, boards: BoardsView, files: FilesView, watch: WatchView, roster: RosterView, status: StatusView };

export default class Main extends View {
  init(p, cx) {
    // The engine states, kept in this view's memory: read again when a seq moved.
    // A view is made once they are read, so it opens on the real teams and tasks.
    const start = (cx, later) => {
      if (this.inner) return;
      const Inner = VIEWS[props()?.view] ?? Board;
      this.inner = new Inner(p);
      this.inner.init?.(p, cx);
      if (later) cx.notify();
    };
    const load = (cx) => cx.spawn(async (cx) => {
      if (this.loading) return;
      this.loading = true;
      // A window (Teams, Boards, a task) reads the engines itself while no board
      // view does: removing a board closes its view, and the window must see it go.
      if (props()?.view) { try { if (await lead(this.me)) { await keepEngines(); await poll(this.me); } } catch {} }
      try { await loadStates(); } catch {}
      this.loading = false;
      const changed = this.gen !== statesGen();
      this.gen = statesGen();
      if (!this.inner && (statesReady() || Date.now() - this.born > 5000)) start(cx, true);
      else if (changed) cx.notify();
    });
    this.born = Date.now();
    this.me = uid("w");
    this.gen = statesGen();
    if (statesReady()) start(cx);
    // The first load from a timer: one spawned straight from init never finishes
    // in a dialog (seen with Herdr 0.1.10), and its busy flag would block the rest.
    cx.timer.after(30, load);
    cx.timer.every(1000, load);
  }
  render(cx) {
    if (!this.inner) return div().size_full();
    // A render changes nothing: the live lists, tasks and team are read once for it.
    return within(() => this.inner.render(cx), true, this.inner.ctx?.() ?? null);
  }
  close(cx) {
    return this.inner?.close?.(cx);
  }
}
