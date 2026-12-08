import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isolatedAgentDir } from "./agent-dir.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { registerConfig } from "../src/config-command.ts";
import { parseEdit } from "../src/config-options.ts";
import type { RouterSettings } from "../src/settings.ts";
import { SettingsStore } from "../src/settings-store.ts";

const model = { provider: "9router", api: "openai-completions", id: "cx/gpt-6.2-sol[1m]" };
test("set / default round trip for every field, exact alias and family, invalid inputs never coerced", () => {
  const s: RouterSettings = {};
  for (const [k, v] of [["repetition-guard", "off"], ["antigravity-prompt", "on"], ["web-fallback", "off"], ["first-content-timeout", "180s"]]) parseEdit([k, v], model).apply(s);
  for (const scope of ["current", "cx/*", "openai/*", "9router/custom-alias", "__proto__"]) parseEdit(["tool-fix", "on", scope], model).apply(s);
  assert.deepEqual(s.toolFix, { [model.id]: true, "cx/*": true, "openai/*": true, "custom-alias": true, ["__proto__"]: true });
  assert.equal(s.firstContentTimeoutSeconds, 180); assert.equal(s.repetitionGuard, false); assert.equal(s.antigravityPrompt, true); assert.equal(s.webFallback, false);
  parseEdit(["first-content-timeout", "off"]).apply(s); assert.equal(s.firstContentTimeoutSeconds, null);
  for (const scope of Object.keys(s.toolFix!)) parseEdit(["tool-fix", "default", scope]).apply(s);
  for (const k of ["repetition-guard", "antigravity-prompt", "web-fallback", "first-content-timeout"]) parseEdit([k, "default"]).apply(s);
  assert.deepEqual(s, {});
  for (const args of [[], ["tool-fix"], ["tool-fix", "on", "*"], ["tool-fix", "on", "cx/*", "junk"], ["retry", "2"], ["oops", "on"], ["web-fallback", "true"], ["web-fallback", "on", "extra"],
    ...["1ms", "0s", "1e3", "2.5", "-1", "86401", "infinity"].map(x => ["first-content-timeout", x])]) assert.throws(() => parseEdit(args, model));
  assert.throws(() => parseEdit(["tool-fix", "on"], { ...model, provider: "openai" }), /Select a 9router/);
});

test("registered status reports manual winner, native catalog scope and Pi retry policy; quick set saves next request", async t => {
  const dir = isolatedAgentDir(t); const store = new SettingsStore(join(dir, "9router-settings.json"));
  let registered: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
  const pi = { registerCommand(name: string, command: typeof registered) { assert.equal(name, "9router-config"); registered = command; } };
  registerConfig(pi as ExtensionAPI, store, () => false);
  const messages: { text: string; type: string }[] = [];
  const ctx = { model, cwd: dir, isProjectTrusted: () => false, mode: "rpc", hasUI: true, ui: { notify: (text: string, type: string) => messages.push({ text, type }) } } as unknown as ExtensionCommandContext;
  const run = async (args: string) => { await registered!.handler(args, ctx); return messages.at(-1)!; };
  let reply = await run("status"); assert.match(reply.text, /On · default for cx\/\*/); assert.match(reply.text, /inactive until \/model loads 9router/); assert.match(reply.text, /Follow Pi · up to 3 retries/);
  assert.equal(existsSync(store.path), false);
  assert.equal((await run("set tool-fix off cx/*")).type, "info"); assert.match((await run("status")).text, /Off · your rule for cx\/\*/);
  ctx.model = { ...ctx.model!, compat: { supportsStrictMode: true } }; assert.match((await run("status")).text, /On · set in models\.json/);
  assert.equal((await run("set first-content-timeout not-a-time")).type, "error");
  reply = await run(""); assert.match(reply.text, /panel requires Pi’s terminal/); assert.deepEqual(store.current(), { toolFix: { "cx/*": false } });
});
