/**
 * Prompt impersonation: replace Pi's default prompt text with a vendor agent's prompt.
 *
 * Only Pi's own default parts are replaced (identity, docs, tool list, tool rules, skills list). Everything else Pi builds after the prompt prefix stays Pi's job and is untouched:
 * --append-system-prompt text, AGENTS.md context, the working directory and any section an
 * extension adds, even one added by a handler that runs after this one.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { isRecord, type ImpersonateStyle } from "./settings.ts";

export interface PromptModel { id: string; name: string; provider: string }
interface PromptSkill { name: string; description: string; filePath: string; disableModelInvocation?: boolean }

/** The subset of Pi's mutable prompt options that impersonation reads and changes. */
export interface PromptOptions {
  customPrompt?: string;
  forceSystemPrompt?: string;
  selectedTools: string[];
  hiddenTools?: string[];
  toolSnippets: Record<string, string>;
  toolGuidelines: Record<string, string[]>;
  promptGuidelines: string[];
  cwd: string;
  skills: PromptSkill[];
  /** Present since Pi 1.10, where Pi sets it again after all handlers and renders its own <model> section. */
  model?: PromptModel;
}

/** Compile-time guard: `npm run typecheck` fails if Pi's prompt options (pinned dev version) stop fitting this subset. */
type HostOptionsFit = NormalizedBuildSystemPromptOptions extends PromptOptions ? true : never;
export const hostOptionsFit: HostOptionsFit = true;

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === "string");

/**
 * Runtime guard for the host object: the peer range is "*" by Pi's convention (Pi docs/packages.md: host packages are
 * peers with a "*" range), so it is deliberately not pinned, and a newer Pi may change this shape.
 * Rather than throwing on every turn, impersonation steps aside and Pi keeps its own prompt.
 */
export function isPromptOptions(value: unknown): value is PromptOptions {
  if (!isRecord(value)) { return false; }
  const { selectedTools, hiddenTools, toolSnippets, toolGuidelines, promptGuidelines, skills, cwd } = value;
  return strings(selectedTools) && (hiddenTools === undefined || strings(hiddenTools)) && isRecord(toolSnippets) && isRecord(toolGuidelines)
    && strings(promptGuidelines) && typeof cwd === "string" && Array.isArray(skills)
    && skills.every(s => isRecord(s) && typeof s.name === "string" && typeof s.description === "string" && typeof s.filePath === "string");
}

/** Pi's own style rules; each vendor prompt brings its own instead. */
const PI_STYLE_RULES = new Set(["Be concise in your responses", "Show file paths clearly when working with files"]);

/**
 * Pi's default tool list and rules, as Pi 1.5.2's buildSystemPrompt renders them (dist/core/system-prompt.js), minus Pi's
 * style rules. test/impersonate.test.ts renders through the real builder, so a change in Pi fails the tests.
 */
function toolsAndRules(o: PromptOptions) {
  const hidden = o.hiddenTools ?? [];
  const declared = o.selectedTools.filter(name => !hidden.includes(name));
  const visible = declared.filter(name => o.toolSnippets[name]);
  const tools = `${visible.length ? visible.map(name => `- ${name}: ${o.toolSnippets[name]}`).join("\n") : "(none)"}\n\nAdditional tools may be available.`;
  const rules: string[] = [];
  const add = (rule: string) => {
    const r = rule.trim();
    if (r && !rules.includes(r) && !PI_STYLE_RULES.has(r)) { rules.push(r); }
  };
  const has = (name: string) => declared.includes(name);
  if ((has("bash") || has("powershell")) && !has("grep") && !has("find") && !has("ls")) {
    add(has("bash") && has("powershell") ? "Use bash or PowerShell for file operations like listing, searching, and finding files"
      : has("powershell") ? "Use PowerShell for file operations like listing, searching, and finding files"
      : "Use bash for file operations like ls, rg, find");
  }
  for (const name of declared) { for (const rule of o.toolGuidelines[name] ?? []) { add(rule); } }
  for (const rule of o.promptGuidelines) { add(rule); }
  return { tools, rules: rules.map(r => `- ${r}`).join("\n"), declared };
}

/** Same visibility rules as Pi: skills need a file reader and must allow model invocation. */
function visibleSkills(o: PromptOptions, declared: string[]) {
  const reader = ["read", "bash"].some(t => declared.includes(t) || o.selectedTools.includes(t));
  return reader ? o.skills.filter(s => !s.disableModelInvocation) : [];
}

const skillLine: Record<ImpersonateStyle, (s: PromptSkill) => string> = {
  codex: s => `- ${s.name}: ${s.description} (file: ${s.filePath})`,
  claude: s => `- ${s.name}: ${s.description} (file: ${s.filePath})`,
  antigravity: s => `- ${s.name} (${s.filePath}): ${s.description}`,
};

const templates = new Map<ImpersonateStyle, string>();
function template(style: ImpersonateStyle): string {
  let text = templates.get(style);
  if (text === undefined) {
    text = readFileSync(new URL(`./impersonate/${style}.md`, import.meta.url), "utf8");
    templates.set(style, text);
  }
  return text;
}

/** Everything the renderer takes from the machine, injectable for deterministic tests. */
export interface RenderEnv { platform: string; shell: string; template(style: ImpersonateStyle): string }
const defaultEnv: RenderEnv = {
  get platform() { return process.platform; },
  get shell() { return basename(process.env.SHELL || "bash"); },
  template,
};

/** `{{#name}}…{{/name}}` keeps a block only when `name` has a value; `{{name}}` inserts it. */
export function fill(text: string, values: Record<string, string>): string {
  const blocks = text.replace(/\{\{#(\w+)\}\}\n([^]*?)\{\{\/\1\}\}\n/g, (_m, name: string, body: string) => values[name] ? body : "");
  const filled = blocks.replace(/\{\{(\w+)\}\}/g, (m, name: string) => {
    // Own keys only: "constructor" or "toString" must not resolve through the prototype.
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) { throw new Error(`Unknown impersonation placeholder ${m}`); }
    return value;
  });
  return filled.replace(/\n{3,}/g, "\n\n").trim();
}

export function renderModel({ id, name, provider }: PromptModel): string {
  return `You are powered by the model ${name} (${name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`}).`;
}

/** The vendor prompt with Pi's live tools, rules, skills, model and working directory filled in. */
export function renderImpersonation(style: ImpersonateStyle, o: PromptOptions, model?: PromptModel, env: RenderEnv = defaultEnv): string {
  const { tools, rules, declared } = toolsAndRules(o);
  // Pi 1.10+ always adds its own <model> section; only older Pi needs the vendor's model line.
  const used = "model" in o ? undefined : model;
  return fill(env.template(style), {
    tools,
    rules,
    skills: visibleSkills(o, declared).map(skillLine[style]).join("\n"),
    cwd: o.cwd.replaceAll("\\", "/"),
    model: used ? renderModel(used) : "",
    platform: env.platform,
    shell: env.shell,
  });
}

/**
 * Swap Pi's default prompt prefix for the vendor prompt, in place. Uses Pi's customPrompt slot, so
 * Pi keeps rendering every later section and extensions that run afterwards still apply.
 * Never overrides a prompt the user or another extension supplied, and never touches an options object it does not recognize.
 */
export function applyImpersonation(style: ImpersonateStyle, o: unknown, model?: PromptModel, env: RenderEnv = defaultEnv): "applied" | "custom-prompt" | "unsupported" {
  if (!isPromptOptions(o)) { return "unsupported"; }
  if (o.customPrompt || o.forceSystemPrompt !== undefined) { return "custom-prompt"; }
  o.customPrompt = renderImpersonation(style, o, model, env);
  // Skills are now listed in the vendor's format; Pi would otherwise list them a second time.
  o.skills = [];
  return "applied";
}
