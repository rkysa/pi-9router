import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isolatedAgentDir } from "./agent-dir.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { registerConfig } from "../src/config-command.ts";
import { configRows, parseEdit } from "../src/config-options.ts";
import { editRow, pickRow } from "../src/config-panel.ts";
import { verifiedModel, type RouterSettings } from "../src/settings.ts";
import { SettingsStore } from "../src/settings-store.ts";

const model = { provider: "9router", api: "openai-completions", id: verifiedModel };
test("set / default round trip for every field, exact alias and family, invalid inputs never coerced", () => {
  const s: RouterSettings = {};
  for (const [k, v] of [["repetition-guard", "off"], ["antigravity-prompt", "on"], ["web-fallback", "off"], ["first-content-timeout", "180s"]]) parseEdit([k, v], model).apply(s);
  for (const scope of ["current", "cx/*", "openai/*", "9router/custom-alias", "__proto__"]) parseEdit(["tool-fix", "on", scope], model).apply(s);
  assert.deepEqual(s.toolFix, { [verifiedModel]: true, "cx/*": true, "openai/*": true, "custom-alias": true, ["__proto__"]: true });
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
  let reply = await run("status"); assert.match(reply.text, /On · verified model default/); assert.match(reply.text, /requires discovered catalog/); assert.match(reply.text, /Follow Pi · up to 3 retries/);
  assert.equal(existsSync(store.path), false);
  assert.equal((await run("set tool-fix off cx/*")).type, "info"); assert.match((await run("status")).text, /Off · user rule: cx\/\*/);
  ctx.model = { ...ctx.model!, compat: { supportsStrictMode: true } }; assert.match((await run("status")).text, /On · Pi model compat \(models.json takes precedence\)/);
  assert.equal((await run("set first-content-timeout not-a-time")).type, "error");
  reply = await run(""); assert.match(reply.text, /panel requires Pi’s terminal/); assert.deepEqual(store.current(), { toolFix: { "cx/*": false } });
});

test("panel stays within narrow terminal widths, navigates, confirms and cancels", async () => {
  const rows = configRows({}, model, "Follow Pi", true);
  for (const [keys, expected] of [[["down", "enter"], "scope"], [["up", "enter"], "web-fallback"], [["esc"], undefined]] as const) {
    const custom: ExtensionCommandContext["ui"]["custom"] = async (factory) => {
      let result: unknown; const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
      const keyMap = { down: "tui.select.down", up: "tui.select.up", enter: "tui.select.confirm", esc: "tui.select.cancel" };
      const component = await factory({ terminal: { rows: 24 }, requestRender() {} } as Parameters<typeof factory>[0], theme as Parameters<typeof factory>[1],
        { matches: (s: keyof typeof keyMap, k: string) => keyMap[s] === k } as Parameters<typeof factory>[2], v => { result = v; });
      for (const width of [18, 38, 120]) assert.ok(component.render(width).every(s => visibleWidth(s) <= width));
      const screen = component.render(120).join("\n"); assert.match(screen, /Model compatibility/); assert.match(screen, /Web search and fetch/);
      for (const key of keys) component.handleInput!(key);
      return result as never;
    };
    assert.equal(await pickRow({ model, ui: { custom } } as unknown as ExtensionCommandContext, rows, "tool-fix", "Saved"), expected);
  }
});
test("panel supports model family, alias, timeout, inherit, read-only and cancelling each editor", async () => {
  const rows = configRows({}, model, "Follow Pi", true);
  for (const [id, picks, expected] of [
    ["scope", ["All routed Codex models · cx/*", "On"], ["tool-fix", "on", "cx/*"]],
    ["scope", ["Choose a specific model or alias…", "Enter another model ID or alias…", "custom", "Off"], ["tool-fix", "off", "custom"]],
    ["scope", ["Choose a specific model or alias…", "Enter another model ID or alias…", "current", "On"], ["tool-fix", "on", "9router/current"]],
    ["tool-fix", ["Inherit (remove this rule)"], ["tool-fix", "default", verifiedModel]],
    ["first-content-timeout", ["Set duration…", "180s"], ["first-content-timeout", "180s"]],
    ["first-content-timeout", ["Set duration…"], undefined], ["scope", [], undefined], ["tool-fix", [], undefined], ["retry", [], undefined],
  ] as const) {
    const answers = [...picks]; const pick = () => answers.shift();
    const ctx = { model, ui: { select: pick, input: pick, notify() {} }, modelRegistry: { getAll: () => [] } } as unknown as ExtensionCommandContext;
    assert.deepEqual(await editRow(ctx, rows.find(r => r.id === id)!, {}), expected);
  }
});
