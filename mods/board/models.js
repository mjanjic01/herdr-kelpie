// What a program says about its models, and what that means for a member's
// model. Pure: state.js fetches the raw text on the team's machine, team.js
// draws the picker and the notices.
//
// A catalog is one of:
//   { kind: "full", models: [...] }    the program lists every model it knows
//                                      (Codex: `codex debug models`)
//   { kind: "aliases", models: [...] } a partial list, e.g. Claude Code's aliases
//                                      from its --help; anything else may still work
//   null                               the program tells us nothing
// A model: { id, name, description, listed, upgrade: { to, note, at } | null }.

// `codex debug models`, or Codex's own models_cache.json: { models: [{ slug, ... }] }.
export function parseCodexCatalog(text) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  const list = Array.isArray(d?.models) ? d.models : Array.isArray(d) ? d : null;
  if (!list?.length) return null;
  const models = list.filter((m) => m && typeof m.slug === "string" && m.slug).map((m) => ({
    id: m.slug,
    name: m.display_name || m.slug,
    description: m.description || "",
    listed: m.visibility == null || m.visibility === "list",
    upgrade: m.upgrade?.model ? {
      to: m.upgrade.model,
      note: m.upgrade.migration_markdown || "",
      at: m.upgrade.retirement_at ? Date.parse(m.upgrade.retirement_at) || null : null,
    } : null,
  }));
  return models.length ? { kind: "full", models } : null;
}

// Claude Code's --help names its aliases in the --model line: 'fable', 'opus', or 'sonnet'.
export function claudeAliases(help) {
  const lines = String(help ?? "").split("\n");
  const at = lines.findIndex((l) => /^\s*--model\b/.test(l));
  if (at < 0) return null;
  // The option's text runs on until the next option.
  let text = lines[at];
  for (let i = at + 1; i < lines.length && !/^\s*-/.test(lines[i]); i++) text += ` ${lines[i].trim()}`;
  const names = [...text.matchAll(/'([a-z][a-z0-9.-]*)'/g)].map((m) => m[1]);
  const unique = [...new Set(names)];
  if (!unique.length) return null;
  return { kind: "aliases", models: unique.map((id) => ({ id, name: id, description: "Always the newest model of this family.", listed: true, upgrade: null })) };
}

const find = (cat, id) => cat?.models.find((m) => m.id === id) ?? null;

// What a member's model means on this catalog.
//   default   no model: the program picks
//   ok        the program offers it
//   retiring  it works, but retires at `at`; `to` is the replacement when the catalog has it
//   retired   its retirement date passed
//   missing   a full catalog does not know it at all
//   unknown   no full catalog to check against (never a warning)
export function modelState(model, cat, now = Date.now()) {
  const id = String(model ?? "").trim();
  if (!id) return { kind: "default" };
  const m = find(cat, id);
  if (!m) return { kind: cat?.kind === "full" ? "missing" : "unknown" };
  if (m.upgrade) {
    const to = find(cat, m.upgrade.to);
    const next = to ? { to: to.id, toName: to.name } : { to: null, toName: null };
    return { kind: m.upgrade.at != null && m.upgrade.at <= now ? "retired" : "retiring", at: m.upgrade.at, note: m.upgrade.note, name: m.name, ...next };
  }
  return { kind: "ok", name: m.name };
}

// A state that should show a warning, and the model to switch to (if any).
export const needsSwitch = (s) => s.kind === "retiring" || s.kind === "retired" || s.kind === "missing";

// The picker's rows: the listed models, then models other members use (for a
// partial catalog), then the current value when none of those has it.
export function pickerItems(cat, current, others = []) {
  const rows = (cat?.models ?? []).filter((m) => m.listed).map((m) => ({ id: m.id, name: m.name, description: m.description }));
  const has = (id) => rows.some((r) => r.id === id);
  if (cat?.kind !== "full") {
    for (const o of others) {
      const id = String(o ?? "").trim();
      if (id && !has(id)) rows.push({ id, name: id, description: "Used by another member." });
    }
  }
  const cur = String(current ?? "").trim();
  if (cur && !has(cur)) {
    const m = find(cat, cur);
    rows.push({ id: cur, name: m?.name ?? cur, description: m?.description ?? "" });
  }
  return rows;
}

// "December 23, 2026" for a retirement notice, in UTC. By hand: the app's
// JavaScript engine has no full Intl, so toLocaleDateString ignores its options.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const day = (ms) => { const d = new Date(ms); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; };
