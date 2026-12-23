import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { isolatedAgentDir } from "./agent-dir.ts";
import { applyImpersonation, fill, isPromptOptions, renderImpersonation, type PromptOptions } from "../src/impersonate.ts";
import { registerImpersonation } from "../src/impersonate-command.ts";
import { SettingsStore } from "../src/settings-store.ts";
import { styles, validateSettings, type ImpersonateStyle, type RouterSettings } from "../src/settings.ts";
import { loadBuildSystemPrompt } from "./pi-system-prompt.ts";
import { nth } from "./helpers.ts";

const buildSystemPrompt = await loadBuildSystemPrompt();

const model = { id: "gpt-6", name: "GPT 6", provider: "9router" };
const identity = {
  codex: "You are Codex, an agent based on GPT-6.",
  claude: "You are Claude Code, Anthropic's official CLI for Claude.",
  antigravity: "<identity>\nYou are Antigravity, a powerful agentic AI assistant designed by the Google Deepmind team.",
};

function options(): PromptOptions & { appendSystemPrompt: string; sections: Record<string, string>; contextFiles: { path: string; content: string }[] } {
  return {
    selectedTools: ["read", "bash", "edit", "write", "web_search"],
    hiddenTools: [],
    toolSnippets: { read: "Read file contents", bash: "Execute bash commands", edit: "Edit files", write: "Write files", web_search: "Search the web" },
    toolGuidelines: { read: ["Use read to examine files instead of cat or sed."], web_search: ["Use web_search for current events."] },
    promptGuidelines: ["Custom guideline from config"],
    appendSystemPrompt: "APPENDED TEXT",
    sections: { early_extension: "EARLY SECTION" },
    cwd: "/work/project",
    contextFiles: [{ path: "/work/project/AGENTS.md", content: "AGENTS RULES" }],
    skills: [
      { name: "deploy", description: "Deploy the app", filePath: "/skills/deploy/SKILL.md" },
      { name: "hidden", description: "Not for the model", filePath: "/skills/hidden/SKILL.md", disableModelInvocation: true },
    ],
  };
}

test("Pi's prompt is untouched when impersonation is off", () => {
  const prompt = buildSystemPrompt(options());
  assert.ok(prompt.startsWith("You are a coding assistant running inside pi"));
  assert.match(prompt, /Pi documentation/);
});

for (const style of styles) {
  test(`${style}: vendor prompt replaces Pi's defaults and keeps everything else`, () => {
    const o = options();
    assert.equal(applyImpersonation(style, o, model), "applied");
    o.sections.late_extension = "LATE SECTION"; // an extension handler that runs after this one
    const prompt = buildSystemPrompt(o);
    assert.ok(prompt.startsWith(identity[style]), prompt.slice(0, 120));
    for (const gone of ["running inside pi", "Pi documentation", "Be concise in your responses", "Show file paths clearly", "{{", "}}", "Not for the model", "<model>\n"]) {
      assert.ok(!prompt.includes(gone), `${style} still contains ${gone}`);
    }
    for (const kept of ["- read: Read file contents", "- web_search: Search the web", "- Use bash for file operations like ls, rg, find",
      "- Use web_search for current events.", "- Custom guideline from config", "/skills/deploy/SKILL.md", "Deploy the app",
      "/work/project", "You are powered by the model GPT 6 (id: gpt-6, provider: 9router).",
      "APPENDED TEXT", "AGENTS RULES", "<early_extension>\nEARLY SECTION", "<late_extension>\nLATE SECTION"]) {
      assert.ok(prompt.includes(kept), `${style} lost ${kept}`);
    }
    assert.ok(prompt.indexOf("APPENDED TEXT") > prompt.indexOf("/skills/deploy/SKILL.md"), "Pi's own sections follow the vendor text");
  });
}

test("skills format follows each vendor", () => {
  const render = (style: ImpersonateStyle) => { const o = options(); applyImpersonation(style, o, model); return o.customPrompt!; };
  assert.match(render("codex"), /^- deploy: Deploy the app \(file: \/skills\/deploy\/SKILL\.md\)$/m);
  assert.match(render("claude"), /^- deploy: Deploy the app \(file: \/skills\/deploy\/SKILL\.md\)$/m);
  assert.match(render("antigravity"), /^- deploy \(\/skills\/deploy\/SKILL\.md\): Deploy the app$/m);
});

test("skill and model blocks disappear when there is nothing to list", () => {
  for (const style of styles) {
    const o = options();
    o.skills = [];
    applyImpersonation(style, o);
    assert.ok(!/<skills_instructions>|^# Available skills|^Available skills:|<model_information>|<model>|You are powered by/m.test(o.customPrompt!), style);
  }
});

test("Pi 1.10+ renders the model itself, so the vendor text leaves it out", () => {
  for (const style of styles) {
    const o = { ...options(), model };
    applyImpersonation(style, o, model);
    assert.ok(!o.customPrompt!.includes("You are powered by"), style);
    assert.deepEqual(o.model, model, "Pi's model is left for Pi to render");
  }
});

test("a custom or forced system prompt is never replaced", () => {
  const custom = { ...options(), customPrompt: "MY SYSTEM.md" };
  assert.equal(applyImpersonation("codex", custom, model), "custom-prompt");
  assert.equal(custom.customPrompt, "MY SYSTEM.md");
  const forced = { ...options(), forceSystemPrompt: "FORCED" };
  assert.equal(applyImpersonation("claude", forced, model), "custom-prompt");
  assert.equal(forced.customPrompt, undefined);
});

test("templates only use known placeholders and balanced blocks", () => {
  for (const style of styles) {
    const text = readFileSync(new URL(`../src/impersonate/${style}.md`, import.meta.url), "utf8");
    const values = { tools: "T", rules: "R", skills: "S", cwd: "C", model: "M", platform: "P", shell: "SH" };
    assert.ok(!fill(text, values).includes("{{"), style);
  }
  assert.throws(() => fill("{{nope}}", {}), /Unknown impersonation placeholder/);
});

test("settings accept only off and the three styles", () => {
  for (const v of ["off", ...styles]) assert.doesNotThrow(() => validateSettings({ impersonate: v }));
  assert.throws(() => validateSettings({ impersonate: "gemini" }), /impersonate/);
});

/** /impersonate wired to an in-memory or file store, recording every notice and status. */
function harness(store: { current(): RouterSettings; update(change: (s: RouterSettings) => void): void }) {
  let command: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
  let handler: ((event: { systemPromptOptions: unknown }, ctx: object) => void) | undefined;
  const statuses: (string | undefined)[] = [];
  registerImpersonation({
    registerCommand(_name: string, def: typeof command) { command = def; },
    on(event: string, fn: typeof handler) { if (event === "before_agent_start") handler = fn; },
  } as unknown as ExtensionAPI, store);
  const notes: { text: string; level: string }[] = [];
  const ctx = { hasUI: true, model, ui: { notify(text: string, level: string) { notes.push({ text, level }); }, setStatus(_k: string, v?: string) { statuses.push(v); } } };
  const run = async (arg: string) => { await command!.handler(arg, ctx as unknown as ExtensionCommandContext); return notes.at(-1)!; };
  const turn = (o: unknown = options()) => { handler!({ systemPromptOptions: o }, ctx); return o; };
  return { run, turn, notes, statuses };
}

function memoryStore(initial: RouterSettings = {}) {
  const settings = { ...initial };
  return { current: () => settings, update: (change: (s: RouterSettings) => void) => change(settings) };
}

test("/impersonate saves the choice, applies it, and off restores Pi's prompt", async t => {
  const store = new SettingsStore(`${isolatedAgentDir(t)}/9router-settings.json`);
  const { run, turn, statuses } = harness(store);
  const prompt = () => buildSystemPrompt(turn() as object);

  assert.ok(prompt().startsWith("You are a coding assistant running inside pi"));
  assert.match((await run("claude")).text, /^Impersonation: claude · the claude system prompt replaces Pi's\. Applies from your next message\.$/);
  assert.equal(store.current().impersonate, "claude");
  assert.equal(statuses.at(-1), "impersonating claude");
  assert.ok(prompt().startsWith(identity.claude));
  await run("off");
  assert.equal(store.current().impersonate, undefined);
  assert.equal(statuses.at(-1), undefined);
  assert.equal(prompt(), buildSystemPrompt(options()));
});

test("/impersonate status and invalid choices explain the usage without saving", async () => {
  const store = memoryStore();
  const { run } = harness(store);
  assert.match((await run("")).text, /^Impersonation: Off · Pi's own system prompt\nUsage: \/impersonate off \| codex \| claude \| antigravity \| status$/);
  assert.match((await run("status")).text, /^Impersonation: Off/);
  const bad = await run("gemini");
  assert.equal(bad.level, "error"); assert.match(bad.text, /^Usage: \/impersonate/);
  assert.deepEqual(store.current(), {});
});

test("a save failure is reported, not thrown", async () => {
  const { run } = harness({ current: () => ({}), update: () => { throw new Error("Settings are being edited."); } });
  const reply = await run("codex");
  assert.deepEqual(reply, { text: "Settings are being edited.", level: "error" });
});

test("a custom system prompt is kept, with one warning per choice", async () => {
  const { run, turn, notes } = harness(memoryStore({ impersonate: "codex" }));
  const custom = () => ({ ...options(), customPrompt: "MINE" });
  for (let i = 0; i < 3; i++) assert.equal((turn(custom()) as PromptOptions).customPrompt, "MINE");
  const warnings = () => notes.filter(n => n.level === "warning");
  assert.equal(warnings().length, 1); assert.match(nth(warnings(), 0).text, /Impersonation \(codex\) skipped: a custom system prompt is set/);
  await run("claude"); turn(custom());
  assert.equal(warnings().length, 2, "a new choice warns again");
});

test("unrecognized prompt options and a broken template leave Pi's prompt, warning once", () => {
  const { turn, notes } = harness(memoryStore({ impersonate: "claude" }));
  const foreign = { selectedTools: "read,bash" };
  turn(foreign); turn(foreign);
  assert.deepEqual(foreign, { selectedTools: "read,bash" }, "an unknown shape is never modified");
  assert.deepEqual(notes.map(n => n.text), ["Impersonation (claude) skipped: this Pi version's prompt options are not recognized. Using Pi's prompt."]);

  const broken = harness(memoryStore({ impersonate: "codex" }));
  const o = options();
  Object.defineProperty(o, "promptGuidelines", { get() { throw new Error("boom"); }, enumerable: true });
  broken.turn(o); broken.turn(o);
  assert.deepEqual(broken.notes.map(n => n.text), ["Impersonation (codex) skipped: boom. Using Pi's prompt."]);
});

test("the options guard accepts Pi's real shape and rejects partial ones", () => {
  assert.equal(isPromptOptions(options()), true);
  for (const bad of [null, [], { ...options(), selectedTools: [1] }, { ...options(), hiddenTools: "x" }, { ...options(), cwd: 1 },
    { ...options(), skills: [{ name: "x" }] }, { ...options(), toolSnippets: undefined }]) assert.equal(isPromptOptions(bad), false, JSON.stringify(bad));
});

test("platform, shell and template come from an injectable environment", () => {
  const env = { platform: "plan9", shell: "rc", template: (style: ImpersonateStyle) => `{{#model}}\n{{model}}\n{{/model}}\n${style} on {{platform}} with {{shell}} in {{cwd}}` };
  assert.equal(renderImpersonation("codex", { ...options(), cwd: "C:\\work" }, undefined, env), "codex on plan9 with rc in C:/work");
  assert.equal(renderImpersonation("claude", options(), model, env), "You are powered by the model GPT 6 (id: gpt-6, provider: 9router).\nclaude on plan9 with rc in /work/project");
});
