import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import { applyEdit, configRows } from "../src/config-options.ts";
import { showConfigPanel } from "../src/config-panel.ts";
import type { SelectedModel } from "../src/routing.ts";
import type { RouterSettings } from "../src/settings.ts";
import { nth } from "./helpers.ts";

const model = { provider: "9router", api: "openai-completions", id: "cx/gpt-6.2-sol[1m]" };
const esc = "\x1b", enter = "\r", down = "\x1b[B", up = "\x1b[A";
interface Driver { screen(width?: number): string; keys(...data: string[]): void; rows(n: number): void; settings: RouterSettings }
async function panel(run: (driver: Driver) => void, selected: SelectedModel = model) {
  const settings: RouterSettings = {};
  let overlays = 0, closed = false;
  const custom: ExtensionCommandContext["ui"]["custom"] = async (factory, options) => {
    overlays++; const placement = options?.overlayOptions; assert.equal((typeof placement === "function" ? placement() : placement)?.width, "84%");
    const terminal = { rows: 44 };
    const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s };
    const component = await factory({ terminal, requestRender() {} } as Parameters<typeof factory>[0], theme as Parameters<typeof factory>[1],
      getKeybindings() as Parameters<typeof factory>[2], () => { closed = true; });
    const driver: Driver = { settings, rows(n) { terminal.rows = n; }, screen(width = 88) {
      const lines = component.render(width); assert.ok(lines.every(line => visibleWidth(line) <= width), `must fit ${width} columns`);
      assert.ok(lines.length <= Math.max(5, Math.floor(terminal.rows * .8))); return lines.join("\n");
    }, keys(...data) { for (const s of data) component.handleInput!(s); } };
    run(driver); assert.equal(closed, false, "edits and Esc from editors must stay inside the original overlay");
    driver.keys(esc); return undefined as never;
  };
  const ctx = { model: selected, modelRegistry: { getAll: () => [selected, { ...model, id: "openai/gpt-5.4-mini" }, ...Array.from({ length: 20 }, (_, n) => ({ ...model, id: `model-${n}` }))] }, ui: { custom } } as unknown as ExtensionCommandContext;
  await showConfigPanel(ctx, "/tmp/test/9router-settings.json", () => ({ settings, rows: configRows(settings, selected, "Follow Pi · up to 3 retries", true) }), edit => applyEdit(edit, settings));
  assert.equal(overlays, 1); assert.equal(closed, true);
}

test("Factorio-style frame shows path, model, route defaults and help; editors filter, save and reset in place", async () => {
  await panel(({ keys, screen, rows, settings }) => {
    assert.match(screen(), /╭─ 9Router settings/); assert.match(screen(), /User settings · \/tmp\/test\/9router-settings.json/);
    assert.match(screen(), /Current model: 9router\/cx\/gpt-6.2-sol\[1m\]/);
    assert.match(screen(), /Codex \(cx\/\*\)\s+On · default/); assert.match(screen(), /OpenAI \(openai\/\*\)\s+On · default/);
    assert.match(screen(42), /…\/9router-settings\.json/); assert.match(screen(), /Web search and fetch/); assert.match(screen(), /Changes are saved immediately/);
    for (const w of [1, 4, 18, 42]) screen(w);
    keys(down, enter); assert.match(screen(), /Use default · On/); assert.match(screen(), /Type to filter/);
    keys("off", enter); assert.deepEqual(settings, { toolFix: { "cx/*": false } }); assert.match(screen(), /Off · your rule for cx\/\*/);
    keys(enter, "no-match"); assert.match(screen(), /No matching choices/); keys(enter, esc);
    assert.deepEqual(settings, { toolFix: { "cx/*": false } });
    keys(enter, "Use default", enter); assert.deepEqual(settings, {});
    rows(17); keys(up, up); assert.match(screen(50), /Try next provider/);
  });
});

test("search a registered model, opt a literal alias in and cancel a nested editor without writing", async () => {
  await panel(({ keys, screen, settings }) => {
    keys(down, down, down, enter, "5.4-mini", enter); assert.match(screen(), /Inherit · On from openai\/\*/);
    keys("Off", enter); assert.deepEqual(settings, { toolFix: { "openai/gpt-5.4-mini": false } });
    keys(enter, enter, "current", enter); assert.match(screen(), /Inherit · Off for other routes/);
    keys("On", enter); assert.equal((settings as RouterSettings).toolFix?.current, true);
    keys(enter, enter, "bad/*", enter); assert.match(screen(), /one exact model ID/);
    keys(esc, esc); assert.deepEqual(settings.toolFix, { "openai/gpt-5.4-mini": false, current: true });
  });
});

test("resizing a scrolled model picker keeps the same visible selection", async () => {
  await panel(({ keys, screen, rows }) => {
    keys(down, down, down, enter, ...Array(15).fill(down));
    const match = /→ (model-\d+)/.exec(screen()); assert.ok(match);
    rows(16); assert.ok(screen(52).includes(`→ ${match[1]} `));
    keys(enter); assert.ok(screen().includes(nth(match, 1))); keys(esc, esc);
  });
});

test("time editor explains first output, rejects bad durations, saves seconds, resets; retries are read-only", async () => {
  await panel(({ keys, screen, settings }) => {
    keys(...Array(5).fill(down), enter, "time limit…", enter, "0", enter); assert.match(screen(), /whole seconds/); assert.deepEqual(settings, {});
    keys("\x7f", "180", enter); assert.equal(settings.firstContentTimeoutSeconds, 180);
    keys(enter, "use default", enter); assert.deepEqual(settings, {});
    keys(down, down, enter); assert.match(screen(), /Read-only: Pi/); keys(esc);
  });
});

test("current-model details do not offer an ineffective edit for manual overrides or direct providers", async () => {
  for (const m of [{ ...model, compat: { supportsStrictMode: false } }, { ...model, provider: "openai" }]) await panel(({ keys, screen, settings }) => {
    keys(enter); assert.match(screen(), /Read-only here: models.json|does not affect direct providers/); assert.doesNotMatch(screen(), /Enter Save/);
    keys(esc); assert.deepEqual(settings, {});
  }, m);
});

test("impersonation is listed read-only with the command that changes it", async () => {
  await panel(({ keys, screen, settings }) => {
    assert.match(screen(), /System prompt/); assert.match(screen(), /Impersonation\s+Off · Pi's own system prompt · default/);
    keys(...Array(9).fill(down), enter); assert.match(screen().replace(/[│\s]+/g, " "), /Change with \/impersonate off \| codex \| claude \| antigravity/); assert.doesNotMatch(screen(), /Enter Save/);
    keys(enter); assert.match(screen(), /System prompt/); assert.deepEqual(settings, {});
  });
});
