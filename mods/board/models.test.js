import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCodexCatalog, claudeAliases, modelState, needsSwitch, pickerItems, day } from "./models.js";

const codexText = readFileSync(new URL("./fixtures/codex-models.json", import.meta.url), "utf8");
const helpText = readFileSync(new URL("./fixtures/claude-help-model.txt", import.meta.url), "utf8");
const BEFORE = Date.parse("2026-12-09T12:00:00Z");
const AFTER = Date.parse("2026-12-24T12:00:00Z");

test("Codex catalog: listed, hidden and retiring models", () => {
  const cat = parseCodexCatalog(codexText);
  assert.equal(cat.kind, "full");
  const sol = cat.models.find((m) => m.id === "gpt-5.6-sol");
  assert.equal(sol.listed, false);
  assert.equal(sol.upgrade.to, "gpt-6.2-sol");
  assert.equal(sol.upgrade.at, Date.parse("2026-12-23T20:00:00Z"));
  assert.equal(cat.models.find((m) => m.id === "gpt-6.2-astra").listed, true);
});

test("Codex catalog: bad input gives no catalog", () => {
  assert.equal(parseCodexCatalog("not json"), null);
  assert.equal(parseCodexCatalog('{"models":[]}'), null);
});

test("Claude aliases come from the --model help line", () => {
  const cat = claudeAliases(helpText);
  assert.equal(cat.kind, "aliases");
  assert.deepEqual(cat.models.map((m) => m.id), ["fable", "opus", "sonnet"]);
  assert.equal(claudeAliases("no options here"), null);
});

test("model states", () => {
  const cat = parseCodexCatalog(codexText);
  assert.equal(modelState("", cat).kind, "default");
  assert.equal(modelState("gpt-6.2-astra", cat).kind, "ok");
  // Hidden but known models are not missing.
  assert.equal(modelState("codex-auto-review", cat).kind, "ok");
  const r = modelState("gpt-5.6-sol", cat, BEFORE);
  assert.equal(r.kind, "retiring");
  assert.equal(r.to, "gpt-6.2-sol");
  assert.equal(r.toName, "GPT-6.2-Sol");
  assert.equal(modelState("gpt-5.6-sol", cat, AFTER).kind, "retired");
  assert.equal(modelState("gpt-4-nothing", cat).kind, "missing");
  // Without a full catalog, nothing is flagged.
  assert.equal(modelState("claude-opus-5-5", claudeAliases(helpText)).kind, "unknown");
  assert.equal(modelState("whatever", null).kind, "unknown");
  assert.equal(needsSwitch(modelState("gpt-4-nothing", cat)), true);
  assert.equal(needsSwitch(modelState("whatever", null)), false);
});

test("an upgrade to a model the catalog lacks offers no switch", () => {
  const cat = { kind: "full", models: [{ id: "old", name: "Old", description: "", listed: false, upgrade: { to: "gone", note: "", at: null } }] };
  const s = modelState("old", cat);
  assert.equal(s.kind, "retiring");
  assert.equal(s.to, null);
});

test("retirement day", () => {
  assert.equal(day(Date.parse("2026-12-23T20:00:00Z")), "December 23, 2026");
});

test("picker rows", () => {
  const cat = parseCodexCatalog(codexText);
  const ids = pickerItems(cat, "gpt-5.6-sol").map((r) => r.id);
  assert.ok(ids.includes("gpt-6.2-sol"));
  assert.ok(!ids.includes("codex-auto-review"));
  // The current value stays a choice even when it is hidden.
  assert.equal(ids.at(-1), "gpt-5.6-sol");
  const claude = pickerItems(claudeAliases(helpText), "claude-opus-5-5", ["claude-opus-5-5", "opus", "claude-sonnet-5-5"]);
  assert.deepEqual(claude.map((r) => r.id), ["fable", "opus", "sonnet", "claude-opus-5-5", "claude-sonnet-5-5"]);
});
