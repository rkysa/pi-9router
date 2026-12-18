import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { isolatedAgentDir } from "./agent-dir.ts";
import { applyImpersonation, fill, styles, type PromptOptions } from "../src/impersonate.ts";
import { registerImpersonation } from "../src/impersonate-command.ts";
import { SettingsStore } from "../src/settings-store.ts";
import { validateSettings } from "../src/settings.ts";

// Pi's real prompt builder (dev dependency), used to check the prompt Pi actually renders.
const { buildSystemPrompt } = await import(new URL("../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js", import.meta.url).href) as
  { buildSystemPrompt(o: object): string };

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
  const render = (style: typeof styles[number]) => { const o = options(); applyImpersonation(style, o, model); return o.customPrompt!; };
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

test("/impersonate saves the choice, applies it, and off restores Pi's prompt", async t => {
  const dir = isolatedAgentDir(t);
  const store = new SettingsStore(`${dir}/9router-settings.json`);
  let command: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
  let handler: ((event: { systemPromptOptions: object }, ctx: object) => void) | undefined;
  const statuses: (string | undefined)[] = [];
  registerImpersonation({
    registerCommand(_name: string, def: typeof command) { command = def; },
    on(event: string, fn: typeof handler) { if (event === "before_agent_start") handler = fn; },
  } as unknown as ExtensionAPI, store);
  const notes: string[] = [];
  const ctx = { hasUI: true, model, ui: { notify(text: string) { notes.push(text); }, setStatus(_k: string, v?: string) { statuses.push(v); } } };
  const run = () => { const o = options(); handler!({ systemPromptOptions: o }, ctx); return buildSystemPrompt(o); };

  assert.ok(run().startsWith("You are a coding assistant running inside pi"));
  await command!.handler("claude", ctx as unknown as ExtensionCommandContext);
  assert.equal(store.current().impersonate, "claude");
  assert.equal(statuses.at(-1), "impersonating claude");
  assert.ok(run().startsWith(identity.claude));
  await command!.handler("off", ctx as unknown as ExtensionCommandContext);
  assert.equal(store.current().impersonate, undefined);
  assert.equal(statuses.at(-1), undefined);
  assert.equal(run(), buildSystemPrompt(options()));
  await command!.handler("gemini", ctx as unknown as ExtensionCommandContext);
  assert.match(notes.at(-1)!, /Usage: \/impersonate/);
});
