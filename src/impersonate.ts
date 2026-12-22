/**
 * Prompt impersonation: replace Pi's default prompt text with a vendor agent's prompt.
 *
 * Only Pi's own default parts are replaced (identity, docs, tool list, tool rules, skills list). Everything else Pi builds after the prompt prefix stays Pi's job and is untouched:
 * --append-system-prompt text, AGENTS.md context, the working directory and any section an
 * extension adds, even one added by a handler that runs after this one.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

export const styles = ["codex", "claude", "antigravity"] as const;
export type ImpersonateStyle = typeof styles[number];
export type ImpersonateSetting = ImpersonateStyle | "off";

export function isImpersonateSetting(value: unknown): value is ImpersonateSetting {
  return value === "off" || styles.includes(value as ImpersonateStyle);
}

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

/** Pi's own style rules; each vendor prompt brings its own instead. */
const PI_STYLE_RULES = new Set(["Be concise in your responses", "Show file paths clearly when working with files"]);

/** Pi's default tool list and rules, as Pi's buildSystemPrompt renders them, minus Pi's style rules. */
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

/** `{{#name}}…{{/name}}` keeps a block only when `name` has a value; `{{name}}` inserts it. */
export function fill(text: string, values: Record<string, string>): string {
  const blocks = text.replace(/\{\{#(\w+)\}\}\n([^]*?)\{\{\/\1\}\}\n/g, (_m, name: string, body: string) => values[name] ? body : "");
  const filled = blocks.replace(/\{\{(\w+)\}\}/g, (m, name: string) => {
    if (!(name in values)) { throw new Error(`Unknown impersonation placeholder ${m}`); }
    return values[name];
  });
  return filled.replace(/\n{3,}/g, "\n\n").trim();
}

export function renderModel({ id, name, provider }: PromptModel) {
  return `You are powered by the model ${name} (${name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`}).`;
}

/** The vendor prompt with Pi's live tools, rules, skills, model and working directory filled in. */
export function renderImpersonation(style: ImpersonateStyle, o: PromptOptions, model?: PromptModel): string {
  const { tools, rules, declared } = toolsAndRules(o);
  // Pi 1.10+ always adds its own <model> section; only older Pi needs the vendor's model line.
  const used = "model" in o ? undefined : model;
  return fill(template(style), {
    tools,
    rules,
    skills: visibleSkills(o, declared).map(skillLine[style]).join("\n"),
    cwd: o.cwd.replaceAll("\\", "/"),
    model: used ? renderModel(used) : "",
    platform: process.platform,
    shell: basename(process.env.SHELL || "bash"),
  });
}

/**
 * Swap Pi's default prompt prefix for the vendor prompt, in place. Uses Pi's customPrompt slot, so
 * Pi keeps rendering every later section and extensions that run afterwards still apply.
 * Never overrides a prompt the user or another extension supplied.
 */
export function applyImpersonation(style: ImpersonateStyle, o: PromptOptions, model?: PromptModel): "applied" | "custom-prompt" {
  if (o.customPrompt || o.forceSystemPrompt !== undefined) { return "custom-prompt"; }
  o.customPrompt = renderImpersonation(style, o, model);
  // Skills are now listed in the vendor's format; Pi would otherwise list them a second time.
  o.skills = [];
  return "applied";
}
