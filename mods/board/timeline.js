// The task window's timeline, pure (tested in timeline.test.js): each run as a
// bar from its start to its result, left to right. A wait longer than GAP_CUT
// between runs is drawn as a short break, so a task that sat overnight still
// shows its runs at a readable size. Runs that overlap go to separate lanes.
//
// Every run gets MIN_PX on top of its share of time (and runs SEP_PX apart), so
// a one-minute run stays visible without spilling over the next one.
export const GAP_CUT = 20 * 60000;
const MIN_PX = 10;
const SEP_PX = 3;
const TICK_STEPS = [5, 10, 15, 30, 60, 120, 240, 480].map((m) => m * 60000);

// runs: [{ id, started, ended?, waits?: [[from, to]], limits?: [[from, to]] }];
// now: the end of a run still going. waits: the person was asked; limits: the
// program was at its usage limit. Returns
// { bars: [{ id, x, w, lane, start, end, waits: [{ x, w }], limits: [{ x, w }] }],
// breaks: [{ x, w, ms }], ticks: [{ x, at }], lanes, width } in px across `width`.
export function timelineLayout(runs, now, width, { breakPx = 40 } = {}) {
  const items = runs.filter((r) => r.started).map((r) => ({ id: r.id, start: r.started, end: Math.max(r.started + 1000, r.ended ?? now), waits: r.waits ?? [], limits: r.limits ?? [] }))
    .sort((a, b) => a.start - b.start);
  if (!items.length) return { bars: [], breaks: [], ticks: [], lanes: 0, width };
  // Blocks of time with no long wait inside.
  const blocks = [];
  for (const it of items) {
    const last = blocks.at(-1);
    if (last && it.start - last.end <= GAP_CUT) last.end = Math.max(last.end, it.end);
    else blocks.push({ start: it.start, end: it.end });
  }
  const spanMs = blocks.reduce((n, b) => n + (b.end - b.start), 0);
  const fixed = items.length * (MIN_PX + SEP_PX) + (blocks.length - 1) * breakPx;
  const scale = Math.max(0, width - fixed) / Math.max(1, spanMs);
  // x of time t: its share of time, plus a run's fixed room for each run that
  // started before t, plus a break for each block before t's.
  const starts = items.map((it) => it.start);
  const x = (t, strict = true) => {
    const k = Math.max(0, blocks.findIndex((b) => t <= b.end));
    const bi = blocks[k] ? k : blocks.length - 1;
    const b = blocks[bi];
    const before = blocks.slice(0, bi).reduce((n, q) => n + (q.end - q.start), 0);
    const ran = starts.filter((s) => (strict ? s < t : s <= t)).length;
    return (before + Math.max(0, Math.min(b.end, t) - b.start)) * scale + ran * (MIN_PX + SEP_PX) + bi * breakPx;
  };
  const laneEnds = [];
  const bars = items.map((it) => {
    let lane = laneEnds.findIndex((e) => e <= it.start);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
    laneEnds[lane] = it.end;
    const x0 = x(it.start);
    const x1 = x(it.end) - SEP_PX;
    const at = (t) => Math.min(x1, Math.max(x0, x(t, false)));
    const spans = (list) => list.map(([a, b]) => ({ x: at(a) - x0, w: at(b ?? it.end) - at(a) })).filter((wt) => wt.w > 1);
    return { id: it.id, x: x0, w: Math.max(MIN_PX, x1 - x0), lane, start: it.start, end: it.end, waits: spans(it.waits), limits: spans(it.limits) };
  });
  const breaks = blocks.slice(1).map((b, i) => ({ x: x(b.start) - breakPx, w: breakPx, ms: b.start - blocks[i].end }));
  // Ticks at round times, far enough apart for a label.
  const ticks = [];
  for (const b of blocks) {
    const step = TICK_STEPS.find((s) => s * scale >= 64) ?? TICK_STEPS.at(-1);
    const tz = new Date(b.start).getTimezoneOffset() * 60000;
    for (let t = Math.ceil((b.start - tz) / step) * step + tz; t <= b.end; t += step) ticks.push({ x: x(t), at: t });
  }
  return { bars, breaks, ticks, lanes: laneEnds.length, width };
}

// The times a run waited for the person: from its "is blocked" line to the
// person's answer (a history line with no member), else to the run's end.
export function waitsOf(run, history) {
  const end = run.ended ?? Infinity;
  const inRun = (history ?? []).filter((h) => h.at >= run.started && h.at <= end);
  const out = [];
  for (let i = 0; i < inRun.length; i++) {
    const h = inRun[i];
    if (h.member !== run.member || !/ is blocked: /.test(String(h.text))) continue;
    const answer = inRun.slice(i + 1).find((x) => !x.member);
    out.push([h.at, answer?.at ?? run.ended ?? null]);
  }
  return out;
}

// The time a run sat at its program's usage limit: from when the engine saw it
// to the run's end (the move to the fallback, or the reset), else to now.
export function limitsOf(run) {
  const seen = run.limit?.seen;
  if (!seen || seen < run.started) return [];
  return [[seen, run.ended ?? null]];
}

// "45s", "12 min", "3 h 5 min", "2 d 4 h".
export function span(ms) {
  const m = Math.round(ms / 60000);
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ""}`;
}
