import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isolatedAgentDir } from "./agent-dir.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { registerConfig } from "../src/config-command.ts";
import { applyEdit, cleanText, commandChoices, describeEdit, modelName, parseArgs } from "../src/config-options.ts";
import type { SelectedModel } from "../src/routing.ts";
import type { RouterSettings } from "../src/settings.ts";
import { SettingsStore } from "../src/settings-store.ts";

const model = { provider: "9router", api: "openai-completions", id: "cx/gpt-6.2-sol[1m]" };
const edit = (s: RouterSettings, args: string[], selected?: SelectedModel) => applyEdit(parseArgs(args, selected), s);
const usage = /\/9router-config — open user settings/;

test("set then default round-trips every field back to an empty file", () => {
  const s: RouterSettings = {};
  for (const [k, v] of [["repetition-guard", "off"], ["antigravity-prompt", "on"], ["web-fallback", "off"], ["first-content-timeout", "180s"]] as const) edit(s, [k, v], model);
  assert.deepEqual(s, { repetitionGuard: false, antigravityPrompt: true, webFallback: false, firstContentTimeoutSeconds: 180 });
  edit(s, ["first-content-timeout", "off"]);
  assert.equal(s.firstContentTimeoutSeconds, null);
  for (const k of ["repetition-guard", "antigravity-prompt", "web-fallback", "first-content-timeout"]) edit(s, [k, "default"]);
  assert.deepEqual(s, {});
});

test("tool-fix scopes: current model, families, a prefixed alias, and a key that looks like a prototype", () => {
  const s: RouterSettings = {};
  for (const scope of ["current", "cx/*", "openai/*", "9router/custom-alias", "__proto__"]) edit(s, ["tool-fix", "on", scope], model);
  assert.deepEqual(s.toolFix, { [model.id]: true, "cx/*": true, "openai/*": true, "custom-alias": true, ["__proto__"]: true });
  assert.equal(Object.getPrototypeOf(s.toolFix), Object.prototype, "an own key, not a prototype change");
  for (const scope of Object.keys(s.toolFix!)) edit(s, ["tool-fix", "default", scope]);
  assert.deepEqual(s, {}, "removing the last rule removes toolFix");
});

test("invalid quick commands are rejected with the reason, never coerced", () => {
  const cases: [string[], RegExp][] = [
    [[], usage], [["tool-fix"], usage], [["tool-fix", "on", "cx/*", "junk"], usage], [["oops", "on"], usage], [["web-fallback", "on", "extra"], usage],
    [["tool-fix", "on", "*"], /exact 9router model ID or alias, cx\/\*, or openai\/\*/],
    [["retry", "2"], /Retries are controlled by Pi’s settings\.json/],
    [["web-fallback", "true"], /Use on, off or default for web-fallback/],
    ...["1ms", "0s", "1e3", "2.5", "-1", "86401", "infinity"].map((x): [string[], RegExp] => [["first-content-timeout", x], /1–86400 whole seconds/]),
  ];
  for (const [args, reason] of cases) assert.throws(() => parseArgs(args, model), reason, args.join(" "));
  assert.throws(() => parseArgs(["tool-fix", "on"], { ...model, provider: "openai" }), /Select a 9router/);
});

test("edits describe themselves, and completions come from the same tables as parsing", () => {
  assert.equal(describeEdit(parseArgs(["first-content-timeout", "90"])), "first-content-timeout: 90s");
  assert.equal(describeEdit(parseArgs(["tool-fix", "off", "current"], model)), `tool-fix ${model.id}: off`);
  assert.equal(describeEdit(parseArgs(["web-fallback", "default"])), "web-fallback: default");
  for (const choice of commandChoices.filter(c => c.startsWith("set "))) assert.doesNotThrow(() => parseArgs(choice.split(" ").slice(1), model), choice);
});

function registered(dir: string) {
  const store = new SettingsStore(join(dir, "9router-settings.json"));
  let command: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
  const pi = { registerCommand(name: string, c: typeof command) { assert.equal(name, "9router-config"); command = c; } };
  registerConfig(pi as ExtensionAPI, store, () => false);
  const messages: { text: string; type: string }[] = [];
  const ctx = { model, cwd: dir, isProjectTrusted: () => false, mode: "rpc", hasUI: true, ui: { notify: (text: string, type: string) => messages.push({ text, type }) } } as unknown as ExtensionCommandContext;
  const run = async (args: string) => { await command!.handler(args, ctx); return messages.at(-1)!; };
  return { store, ctx, run, command: command! };
}

test("status reports the route default, an inactive native catalog and Pi's retry policy without writing", async t => {
  const { store, run } = registered(isolatedAgentDir(t));
  const reply = await run("status");
  assert.match(reply.text, /On · default for cx\/\*/);
  assert.match(reply.text, /inactive until \/model loads 9router/);
  assert.match(reply.text, /Follow Pi · up to 3 retries/);
  assert.match(reply.text, /Impersonation: Off · Pi's own system prompt/);
  assert.equal(existsSync(store.path), false);
});

test("a quick set is saved for the next request; models.json compat wins; errors are reported as errors", async t => {
  const { store, ctx, run } = registered(isolatedAgentDir(t));
  const saved = await run("set tool-fix off cx/*");
  assert.equal(saved.type, "info"); assert.match(saved.text, /^Saved tool-fix cx\/\*: off\. Current model: Off · your rule for cx\/\*\.$/);
  assert.match((await run("status")).text, /Off · your rule for cx\/\*/);
  ctx.model = { ...ctx.model!, compat: { supportsStrictMode: true } };
  assert.match((await run("status")).text, /On · set in models\.json/);
  const failed = await run("set first-content-timeout not-a-time");
  assert.equal(failed.type, "error"); assert.match(failed.text, /whole seconds/);
  const panel = await run("");
  assert.match(panel.text, /panel requires Pi’s terminal/);
  assert.deepEqual(store.current(), { toolFix: { "cx/*": false } });
});

test("without a UI, replies go to stderr instead of disappearing", async t => {
  const { ctx, run } = registered(isolatedAgentDir(t));
  const written: string[] = [];
  const original = process.stderr.write;
  process.stderr.write = ((chunk: string) => { written.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try { (ctx as { hasUI: boolean }).hasUI = false; await run("help").catch(() => {}); }
  finally { process.stderr.write = original; }
  assert.match(written.join(""), usage);
});

test("argument completions filter the shared choices", async t => {
  const { command } = registered(isolatedAgentDir(t));
  const matches = await command.getArgumentCompletions!("set web");
  assert.deepEqual(matches?.map(m => m.value), ["set web-fallback off"]);
  assert.equal(await command.getArgumentCompletions!("zzz"), null);
});

test("model names and paths shown in the terminal cannot carry control sequences", () => {
  assert.equal(cleanText("cx/\x1b[31mred\x1b[0m\u0007\u200bmodel\n"), "cx/redmodel");
  assert.equal(cleanText("ag/gemini-3 ✓ 模型"), "ag/gemini-3 ✓ 模型", "printable text is kept");
  assert.equal(modelName({ ...model, id: "evil\x1b]0;title\x07" }), "9router/evil");
  assert.equal(modelName(), "(no model selected)");
});
