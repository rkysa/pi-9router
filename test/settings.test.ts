import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { defaults, preferences, toolFixFor, validateSettings, validSelector } from "../src/settings.ts";
import { SettingsStore } from "../src/settings-store.ts";

const model = (id: string) => ({ provider: "9router", api: "openai-completions", id });
const routedCodex = "cx/gpt-6.2-sol[1m]";
const enabled = (rules: Record<string, boolean>, id: string) => toolFixFor({ toolFix: rules }, model(id)).enabled;
test("tool fix: Pi model compat > exact > family > routed OpenAI/Codex default > off; no provider bleed", () => {
  assert.deepEqual(preferences({}), defaults);
  assert.equal(preferences({ firstContentTimeoutSeconds: null }).firstContentTimeoutSeconds, null);
  for (const id of [routedCodex, "cx/future-model", "openai/gpt-5.4", "openai/future-model"]) assert.equal(enabled({}, id), true, id);
  assert.ok(validSelector(routedCodex));
  assert.equal(enabled({ [routedCodex]: false }, routedCodex), false);
  for (const id of ["cx", "cx/", "openai-compatible/gpt-5.4", "gpt-5.4", "my-alias", "constructor", "__proto__", "ag/gemini"]) assert.equal(enabled({}, id), false, id);
  for (const [id, family] of [["cx/a", "cx/*"], ["openai/a", "openai/*"]]) {
    assert.equal(enabled({ [family]: true }, id), true);
    assert.equal(enabled({ [family]: true, [id]: false }, id), false);
    assert.equal(enabled({ [family]: false, [id]: true }, id), true);
  }
  assert.equal(enabled({ "cx/*": false }, routedCodex), false);
  assert.equal(enabled({ "my-alias": true }, "my-alias"), true);
  assert.equal(enabled({ "cx/*": true }, "cxish/a"), false);
  for (const manual of [true, false]) {
    const result = toolFixFor({ toolFix: { [routedCodex]: !manual } }, { ...model(routedCodex), compat: { supportsStrictMode: manual } });
    assert.equal(result.enabled, manual); assert.match(result.source, /models.json/);
  }
  for (const m of [undefined, { ...model(routedCodex), provider: "openai-codex" }, { ...model(routedCodex), provider: "openai" }, { ...model(routedCodex), api: "openai-responses" }]) {
    assert.equal(toolFixFor({ toolFix: { "cx/*": true } }, m).enabled, false);
  }
});

test("validate the whole document; do not coerce invalid booleans, timeouts or selectors", () => {
  for (const v of [null, [], { typo: true }, { toolFix: [] }, { toolFix: { "cx/**": true } }, { toolFix: { "*": false } },
    { toolFix: { "cx/a": 1 } }, { repetitionGuard: "off" }, ...[0, -1, 0.5, 86_401, Infinity, "180"].map(firstContentTimeoutSeconds => ({ firstContentTimeoutSeconds }))]) {
    assert.throws(() => validateSettings(v));
  }
  assert.equal(validateSettings({ firstContentTimeoutSeconds: 86_400 }).firstContentTimeoutSeconds, 86_400);
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "router-settings-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new SettingsStore(join(dir, "settings.json")) };
}
test("fresh store does not write on read; distinct sessions merge and see edits immediately", t => {
  const { store, dir } = fixture(t); const other = new SettingsStore(store.path);
  assert.deepEqual(store.current(), {}); assert.deepEqual(readdirSync(dir), []);
  store.update(s => { s.webFallback = false; });
  other.update(s => { s.toolFix = { "cx/*": false }; });
  assert.deepEqual(store.current(), { webFallback: false, toolFix: { "cx/*": false } });
  assert.equal(statSync(store.path).mode & 0o777, 0o600); assert.deepEqual(readdirSync(dir), ["settings.json"]);
  unlinkSync(store.path); assert.deepEqual(other.current(), {});
});
test("a malformed file, stale lock or failed validation cannot clobber settings", t => {
  const { store } = fixture(t); store.update(s => { s.antigravityPrompt = false; });
  writeFileSync(store.path + ".lock", ""); assert.throws(() => store.update(s => { s.webFallback = false; }), /being edited/); unlinkSync(store.path + ".lock");
  assert.throws(() => store.update(s => { s.firstContentTimeoutSeconds = -1; }));
  assert.deepEqual(store.current(), { antigravityPrompt: false });
  writeFileSync(store.path, "{malformed"); assert.deepEqual(store.current(), { antigravityPrompt: false }); assert.match(store.warning!, /Invalid JSON/);
  assert.throws(() => store.update(s => { s.webFallback = true; }), /Invalid JSON/); assert.equal(readFileSync(store.path, "utf8"), "{malformed");
  writeFileSync(store.path, "{}"); assert.deepEqual(store.current(), {}); assert.equal(store.warning, undefined);
});
test("do not follow a settings symlink or replace its target", t => {
  const { store, dir } = fixture(t); const target = join(dir, "actual"); writeFileSync(target, "{}"); symlinkSync(target, store.path);
  assert.throws(() => store.update(s => { s.webFallback = false; })); assert.equal(readFileSync(target, "utf8"), "{}");
});
