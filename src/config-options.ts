import { stripVTControlCharacters } from "node:util";
import { familyToolFix, isAgRoute, isRouterChat, routeFamily, savedToolRule, stripProviderPrefix, toolFixFor, type SelectedModel } from "./routing.ts";
import { defaults, families, maxTimeoutSeconds, preferences, validSelector, validTimeout, type ImpersonateSetting, type RouterSettings } from "./settings.ts";

/** CLI name → stored boolean field. Help, completions, parsing and panel rows all derive from this table. */
export const switches = {
  "antigravity-prompt": "antigravityPrompt",
  "repetition-guard": "repetitionGuard",
  "web-fallback": "webFallback",
} as const;
export type Switch = keyof typeof switches;
const isSwitch = (key: string | undefined): key is Switch => key !== undefined && Object.hasOwn(switches, key);

export const help = [
  "/9router-config — open user settings",
  "/9router-config status — explain the current model’s effective settings",
  "Routed Codex (cx/*) and OpenAI (openai/*) can skip unused tool arguments by default. Direct providers never change.",
  "set tool-fix on|off|default [current | cx/* | openai/* | exact-model-or-alias]",
  "Example: /9router-config set tool-fix off current — change just the selected 9router model.",
  `set first-content-timeout <1–${maxTimeoutSeconds}s>|off|default`,
  ...Object.keys(switches).map(key => `set ${key} on|off|default`),
  "Prefix each set command with /9router-config. Use default to remove your override. Changes go to 9router-settings.json, not models.json. Retries follow Pi’s settings.json (retry). Impersonation uses /impersonate.",
].join("\n");

/** Argument completions for /9router-config, derived from the same tables as help and parsing. */
export const commandChoices: readonly string[] = [
  "status", "help",
  ...["off current", "default current", ...families.flatMap(f => [`off ${f}`, `on ${f}`])].map(rest => `set tool-fix ${rest}`),
  "set first-content-timeout 180s", "set first-content-timeout off",
  ...Object.keys(switches).map(key => `set ${key} off`),
];

export const cleanText = (text: string): string => stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, "");
export function modelName(model?: SelectedModel): string {
  return model ? cleanText(`${model.provider}/${model.id}`) : "(no model selected)";
}
export function describeImpersonation(mode: ImpersonateSetting): string {
  return mode === "off" ? "Off · Pi's own system prompt" : `${mode} · the ${mode} system prompt replaces Pi's`;
}
const onOff = (v: boolean) => v ? "On" : "Off";
const timeoutLabel = (v: number | null) => v === null ? "Off" : `${v} second${v === 1 ? "" : "s"}`;

/** Whole seconds such as `180` or `180s`, within the supported range. Shared by quick commands and the panel. */
export function parseSeconds(value: string): number {
  const seconds = /^\d+s?$/.test(value) ? Number.parseInt(value, 10) : Number.NaN;
  if (!validTimeout(seconds)) { throw new Error(`Use 1–${maxTimeoutSeconds} whole seconds (e.g. 180s), off, or default.`); }
  return seconds;
}

/** One literal model ID or alias: a tool-fix exception never takes a route pattern. */
export function exactSelector(id: string): string {
  if (!validSelector(id) || id.includes("*")) { throw new Error("Enter one exact model ID or alias, not a route pattern."); }
  return id;
}

export function selector(input: string | undefined, model?: SelectedModel): string {
  let id = input;
  if (!id || id === "current") {
    if (!isRouterChat(model)) { throw new Error("Select a 9router Chat Completions model, or specify a 9router route such as cx/*."); }
    id = model.id;
  } else { id = stripProviderPrefix(id); }
  if (!validSelector(id)) { throw new Error("Use an exact 9router model ID or alias, cx/*, or openai/*."); }
  return id;
}

export type Tri = "on" | "off" | "default";
const isTri = (v: string | undefined): v is Tri => v === "on" || v === "off" || v === "default";

/** A validated settings change. The panel builds these directly; quick commands parse them from arguments. */
export type SettingEdit =
  | { key: "tool-fix"; value: Tri; scope: string }
  | { key: "first-content-timeout"; value: number | "off" | "default" }
  | { key: Switch; value: Tri };

/** Parse first so invalid commands never acquire a lock or touch the file. */
export function parseArgs(args: string[], model?: SelectedModel): SettingEdit {
  const [key, value, scope] = args;
  if (key === "retry" || key === "retries") { throw new Error("Retries are controlled by Pi’s settings.json (retry.enabled and retry.maxRetries), not by this extension."); }
  if (!value || args.length > (key === "tool-fix" ? 3 : 2)) { throw new Error(help); }
  if (key === "first-content-timeout") {
    return { key, value: value === "default" || value === "off" ? value : parseSeconds(value) };
  }
  if (!isTri(value)) { throw new Error(`Use on, off or default for ${key}.`); }
  if (key === "tool-fix") { return { key, value, scope: selector(scope, model) }; }
  if (!isSwitch(key)) { throw new Error(help); }
  return { key, value };
}

export function describeEdit(edit: SettingEdit): string {
  if (edit.key === "tool-fix") { return `tool-fix ${edit.scope}: ${edit.value}`; }
  if (edit.key === "first-content-timeout") {
    const limit = typeof edit.value === "number" ? `${edit.value}s` : edit.value;
    return `first-content-timeout: ${limit}`;
  }
  return `${edit.key}: ${edit.value}`;
}

function applyToolRule(s: RouterSettings, id: string, value: Tri): void {
  if (value !== "default") { s.toolFix = { ...s.toolFix, [id]: value === "on" }; return; }
  if (!s.toolFix) { return; }
  delete s.toolFix[id];
  if (!Object.keys(s.toolFix).length) { delete s.toolFix; }
}

function applyTimeout(s: RouterSettings, value: number | "off" | "default"): void {
  if (value === "default") { delete s.firstContentTimeoutSeconds; }
  else { s.firstContentTimeoutSeconds = value === "off" ? null : value; }
}

export function applyEdit(edit: SettingEdit, s: RouterSettings): void {
  if (edit.key === "tool-fix") { applyToolRule(s, edit.scope, edit.value); return; }
  if (edit.key === "first-content-timeout") { applyTimeout(s, edit.value); return; }
  const field = switches[edit.key];
  if (edit.value === "default") { delete s[field]; } else { s[field] = edit.value === "on"; }
}

type RowId = "tool-fix" | "models" | typeof families[number] | Switch | "first-content-timeout" | "retry" | "impersonate";
type Editor =
  | { kind: "switch"; key: "tool-fix"; scope: string; stored?: boolean; inherit: string }
  | { kind: "switch"; key: Switch; stored?: boolean; inherit: string }
  | { kind: "duration"; stored?: number | null } | { kind: "models" } | { kind: "info" };
export interface ConfigRow { id: RowId; section: string; label: string; value: string; help: string; edit: Editor }
const tools = "Tool calls · skip unused arguments";
const origin = (v: unknown) => v === undefined ? "default" : "your setting";

export function modelRow(s: RouterSettings, model?: SelectedModel): ConfigRow {
  const base = { section: tools, id: "tool-fix", label: "This model" } as const;
  if (!isRouterChat(model)) { return { ...base, value: "Not a routed chat model", help: "This fix does not affect direct providers. You can still edit the 9router routes below.", edit: { kind: "info" } }; }
  const fix = toolFixFor(s, model), value = `${onOff(fix.enabled)} · ${fix.source}`;
  if (fix.managedByPi) {
    return { ...base, value, help: "Read-only here: models.json sets this model’s tool behavior and takes priority over 9router rules.", edit: { kind: "info" } };
  }
  const f = routeFamily(model.id);
  const inherit = `${onOff(familyToolFix(s, f).enabled)} ${f ? `from ${f}` : "for other routes"}`;
  return { ...base, value, help: "On lets this model skip unused tool arguments. Off leaves Pi’s normal tool request unchanged. Tools still check their inputs.",
    edit: { kind: "switch", key: "tool-fix", scope: model.id, stored: savedToolRule(s, model.id), inherit } };
}

export function configRows(s: RouterSettings, model: SelectedModel | undefined, retry: string, nativeCatalog: boolean): ConfigRow[] {
  const p = preferences(s), routed = isRouterChat(model);
  const guardScope = !routed ? " · not active here" : !nativeCatalog ? " · inactive until /model loads 9router" : "";
  const toggle = (section: string, key: Switch, label: string, help: string, scope = ""): ConfigRow => {
    const field = switches[key];
    return { section, id: key, label, value: `${onOff(p[field])} · ${origin(s[field])}${scope}`, help,
      edit: { kind: "switch", key, stored: s[field], inherit: onOff(defaults[field]) } };
  };
  const exacts = Object.keys(s.toolFix ?? {}).filter(id => !families.some(f => f === id)).length;
  return [modelRow(s, model), ...families.map((f): ConfigRow => ({ section: tools, id: f,
    label: f === "cx/*" ? "Codex (cx/*)" : "OpenAI (openai/*)", value: `${onOff(familyToolFix(s, f).enabled)} · ${origin(savedToolRule(s, f))}`,
    help: `On lets every 9router/${f} model omit unused tool arguments. A rule for one model wins over this family setting.`,
    edit: { kind: "switch", key: "tool-fix", scope: f, stored: savedToolRule(s, f), inherit: onOff(familyToolFix({}, f).enabled) } })),
    { section: tools, id: "models", label: "Model exceptions…", value: exacts ? `${exacts} saved` : "None saved", edit: { kind: "models" },
      help: "Choose a routed model or enter an alias to turn the fix on or off just for it. Unknown aliases start off." },
    toggle("Antigravity (ag/*)", "antigravity-prompt", "Adjust Pi’s prompt", "Adjust Pi’s built-in introduction and docs for ag/* only. Custom prompts and chat history stay unchanged.", routed && isAgRoute(model.id) ? "" : " · not active here"),
    { section: "Response recovery", id: "first-content-timeout", label: "Wait for first output", value: `${timeoutLabel(p.firstContentTimeoutSeconds)} · ${origin(s.firstContentTimeoutSeconds)}${guardScope}`,
      help: "Stop if no text, reasoning or tool arguments arrive in time. Once output starts, this timer stops.", edit: { kind: "duration", stored: s.firstContentTimeoutSeconds } },
    toggle("Response recovery", "repetition-guard", "Stop repeated output", "Stop a request stuck repeating the same text or invisible characters. Normal repeated words are fine.", guardScope),
    { section: "Response recovery", id: "retry", label: "Automatic retries", value: retry, edit: { kind: "info" },
      help: "Read-only: Pi sets the retry limit in settings.json (retry.enabled and retry.maxRetries). Cancelling by hand never retries." },
    toggle("Web search and fetch", "web-fallback", "Try next provider", "If a 9router web search or fetch fails, try the next web provider. Off tries only the first. Independent of your chat model."),
    { section: "System prompt", id: "impersonate", label: "Impersonation", value: `${describeImpersonation(p.impersonate)} · ${origin(s.impersonate)}`, edit: { kind: "info" },
      help: "Change with /impersonate off | codex | claude | antigravity. Applies to every model." },
  ];
}

export function configStatus(rows: ConfigRow[], model: SelectedModel | undefined, path: string, warning?: string): string {
  const lines = [`Current model: ${modelName(model)}`];
  let section = "";
  for (const row of rows) {
    if (row.section !== section) { section = row.section; lines.push("", section); }
    lines.push(`  ${row.label}: ${row.value}`);
  }
  return [...lines, "", `User settings: ${cleanText(path)}`, "Saved changes apply on the next request. Direct providers are unchanged.", ...(warning ? [warning] : [])].join("\n");
}
