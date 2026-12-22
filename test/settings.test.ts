import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { toolFixFor } from "../src/routing.ts";
import { defaults, preferences, validateSettings, validSelector } from "../src/settings.ts";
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
  for (const [id, family] of [["cx/a", "cx/*"], ["openai/a", "openai/*"]] as const) {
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
  const cases: [unknown, RegExp][] = [
    [null, /Expected a JSON object/], [[], /Expected a JSON object/], [{ typo: true }, /Unrecognized 9router setting/],
    ...[[], { "cx/**": true }, { "*": false }, { "cx/a": 1 }].map((toolFix): [unknown, RegExp] => [{ toolFix }, /Expected toolFix to map/]),
    [{ repetitionGuard: "off" }, /Expected repetitionGuard to be a boolean/],
    [{ impersonate: "gemini" }, /Expected impersonate to be off, codex, claude, antigravity/],
    ...[0, -1, 0.5, 86_401, Infinity, "180"].map((firstContentTimeoutSeconds): [unknown, RegExp] => [{ firstContentTimeoutSeconds }, /Expected firstContentTimeoutSeconds to be 1–86400/]),
  ];
  for (const [value, reason] of cases) assert.throws(() => validateSettings(value), reason, JSON.stringify(value));
  assert.equal(validateSettings({ firstContentTimeoutSeconds: 86_400 }).firstContentTimeoutSeconds, 86_400);
  assert.deepEqual(validateSettings({ impersonate: "claude", firstContentTimeoutSeconds: null }), { impersonate: "claude", firstContentTimeoutSeconds: null });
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
  writeFileSync(store.path + ".lock", ""); assert.throws(() => store.update(s => { s.webFallback = false; }), /being edited.*remove the stale lock/); unlinkSync(store.path + ".lock");
  assert.throws(() => store.update(s => { s.firstContentTimeoutSeconds = -1; }), /Expected firstContentTimeoutSeconds/);
  assert.deepEqual(store.current(), { antigravityPrompt: false });
  writeFileSync(store.path, "{malformed"); assert.deepEqual(store.current(), { antigravityPrompt: false }); assert.match(store.load().warning!, /Cannot read .*settings\.json: Invalid JSON\. Using last valid settings/);
  assert.throws(() => store.update(s => { s.webFallback = true; }), /Invalid JSON/); assert.equal(readFileSync(store.path, "utf8"), "{malformed");
  writeFileSync(store.path, "{}"); assert.deepEqual(store.current(), {}); assert.equal(store.load().warning, undefined);
});
test("a failed save reports its own error and leaves no temporary file or lock", t => {
  const { store, dir } = fixture(t);
  assert.throws(() => store.update(s => { s.webFallback = false; mkdirSync(store.path); }), /rename/);
  assert.deepEqual(readdirSync(dir), ["settings.json"]);
});
test("a failed cleanup does not hide why the save failed", t => {
  const { store, dir } = fixture(t); const renameError = new Error("rename failed"); const cleanupError = new Error("cleanup failed");
  const unlink = fs.unlinkSync;
  t.mock.method(fs, "renameSync", () => { throw renameError; });
  t.mock.method(fs, "unlinkSync", (path: fs.PathLike) => { if (String(path).endsWith(".tmp")) throw cleanupError; unlink(path); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => store.update(s => { s.webFallback = false; }), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /^rename failed \(temporary file left behind: /);
    assert.equal(error.cause, renameError); assert.deepEqual(error.errors, [renameError, cleanupError]);
    return true;
  });
  assert.equal(readdirSync(dir).some(name => name.endsWith(".lock")), false);
});
test("do not follow a settings symlink or replace its target", t => {
  const { store, dir } = fixture(t); const target = join(dir, "actual"); writeFileSync(target, "{}"); symlinkSync(target, store.path);
  assert.throws(() => store.update(s => { s.webFallback = false; }), /ELOOP|symbolic link/); assert.equal(readFileSync(target, "utf8"), "{}");
});

test("only a small regular file is read, and nothing larger is ever written", t => {
  const { store } = fixture(t); store.update(s => { s.webFallback = false; });
  writeFileSync(store.path, JSON.stringify({ toolFix: {} }).padEnd(64 * 1024 + 1));
  assert.deepEqual(store.load(), { settings: { webFallback: false }, warning: `Cannot read ${store.path}: Expected a regular settings file of at most 64 KiB. Using last valid settings or defaults.` });
  unlinkSync(store.path); mkdirSync(store.path);
  assert.match(store.load().warning!, /Expected a regular settings file/);
  rmSync(store.path, { recursive: true });
  const many = Object.fromEntries(Array.from({ length: 3000 }, (_, n) => [`model-${n}-with-a-long-alias`, true]));
  assert.throws(() => store.update(s => { s.toolFix = many; }), /Settings would exceed 64 KiB/);
  assert.deepEqual(readdirSync(store.path.replace(/\/settings\.json$/, "")), [], "no partial or temp file is left");
});

test("an unchanged file is not parsed again, but any rewrite is seen", t => {
  const { store } = fixture(t); store.update(s => { s.repetitionGuard = false; });
  const first = store.current();
  assert.equal(store.current(), first, "same file identity reuses the parsed settings");
  writeFileSync(store.path, JSON.stringify({ repetitionGuard: true }));
  const later = new Date(Date.now() + 5000); utimesSync(store.path, later, later);
  assert.deepEqual(store.current(), { repetitionGuard: true });
  const sameSize = JSON.stringify({ repetitionGuard: false }).padEnd(JSON.stringify({ repetitionGuard: true }).length + 1);
  writeFileSync(store.path, sameSize);
  assert.deepEqual(store.current(), { repetitionGuard: false });
});
