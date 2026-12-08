import { stripVTControlCharacters } from "node:util";
import { defaults, families, isRouterChat, maxTimeoutSeconds, preferences, toolFixFor, validSelector, validTimeout, type RouterSettings, type SelectedModel } from "./settings.ts";

const switches = {
  "antigravity-prompt": "antigravityPrompt",
  "repetition-guard": "repetitionGuard",
  "web-fallback": "webFallback",
} as const;
export const help = [
  "/9router-config — open user settings",
  "/9router-config status — explain the current model’s effective settings",
  "set tool-fix on|off|default [current | cx/* | openai/* | model-id]",
  `set first-content-timeout <1–${maxTimeoutSeconds}s>|off|default`,
  ...Object.keys(switches).map(key => `set ${key} on|off|default`),
  "Prefix each set command with /9router-config. Use default to remove your override. Retries follow Pi’s settings.json (retry).",
].join("\n");

export function modelName(model?: SelectedModel) {
  return model ? stripVTControlCharacters(`${model.provider}/${model.id}`).replace(/[\p{Cc}\p{Cf}]/gu, "") : "(no model selected)";
}
const onOff = (v: boolean) => v ? "On" : "Off";
const timeoutLabel = (v: number | null) => v === null ? "Off" : `${v} second${v === 1 ? "" : "s"}`;

export function selector(input: string | undefined, model?: SelectedModel) {
  let id = input;
  if (!id || id === "current") {
    if (!isRouterChat(model)) throw new Error("Select a 9router Chat Completions model, or specify a 9router route such as cx/*.");
    id = model.id;
  } else id = id.replace(/^9router\//, "");
  if (!validSelector(id)) throw new Error("Use an exact 9router model ID or alias, cx/*, or openai/*.");
  return id;
}

/** Parse first so invalid commands never acquire a lock or touch the file. Used by both the panel and quick commands. */
export function parseEdit(args: string[], model?: SelectedModel): { describe: string; apply(settings: RouterSettings): void } {
  const [key, value, scope] = args;
  if (key === "retry" || key === "retries") throw new Error("Retries are controlled by Pi’s settings.json (retry.enabled and retry.maxRetries), not by this extension.");
  if (!value || args.length > (key === "tool-fix" ? 3 : 2)) throw new Error(help);
  if (key === "first-content-timeout") {
    const seconds = /^\d+s?$/.test(value) ? Number.parseInt(value, 10) : NaN;
    if (value !== "default" && value !== "off" && !validTimeout(seconds)) throw new Error(`Use 1–${maxTimeoutSeconds} whole seconds (e.g. 180s), off, or default.`);
    return { describe: `first-content-timeout: ${value}`, apply(s) {
      if (value === "default") delete s.firstContentTimeoutSeconds; else s.firstContentTimeoutSeconds = value === "off" ? null : seconds;
    } };
  }
  if (value !== "on" && value !== "off" && value !== "default") throw new Error(`Use on, off or default for ${key}.`);
  if (key === "tool-fix") {
    const id = selector(scope, model);
    return { describe: `tool-fix ${id}: ${value}`, apply(s) {
      if (value !== "default") s.toolFix = { ...s.toolFix, [id]: value === "on" };
      else if (s.toolFix) { delete s.toolFix[id]; if (!Object.keys(s.toolFix).length) delete s.toolFix; }
    } };
  }
  if (!Object.hasOwn(switches, key)) throw new Error(help);
  const field = switches[key as keyof typeof switches];
  return { describe: `${key}: ${value}`, apply(s) { if (value === "default") delete s[field]; else s[field] = value === "on"; } };
}

export type RowId = "tool-fix" | "scope" | keyof typeof switches | "first-content-timeout" | "retry";
export interface ConfigRow { id: RowId; section: string; label: string; value: string; help: string }
export function configRows(settings: RouterSettings, model: SelectedModel | undefined, retry: string, nativeCatalog: boolean): ConfigRow[] {
  const p = preferences(settings), fix = toolFixFor(settings, model);
  const origin = (key: keyof typeof defaults) => Object.hasOwn(settings, key) ? "user" : "default";
  const rules = Object.keys(settings.toolFix ?? {}).length;
  const routed = isRouterChat(model);
  const guardScope = !routed ? " · not active here" : !nativeCatalog ? " · requires discovered catalog" : "";
  return [
    { section: "Model compatibility", id: "tool-fix", label: "Keep optional tool fields optional", value: `${onOff(fix.enabled)} · ${fix.source}`,
      help: "Lets Codex omit unused tool arguments. Factorio still validates every call. Explicit Pi model compat always wins." },
    { section: "Model compatibility", id: "scope", label: "Apply this fix to…", value: rules ? `${rules} user rule${rules === 1 ? "" : "s"}` : "Choose models or routes",
      help: `Set or remove a rule for the current model, ${families.join(", ")}, or a specific 9router model or alias.` },
    { section: "Model compatibility", id: "antigravity-prompt", label: "Antigravity prompt workaround", value: `${onOff(p.antigravityPrompt)} · ${origin("antigravityPrompt")} · ag/* only${routed && model.id.startsWith("ag/") ? "" : " · not active here"}`,
      help: "Adjust only Pi’s default identity and docs on 9router/ag/*. Custom prompts, tools and history are left alone." },
    { section: "Response recovery", id: "first-content-timeout", label: "Wait for first content", value: `${timeoutLabel(p.firstContentTimeoutSeconds)} · ${origin("firstContentTimeoutSeconds")}${guardScope}`,
      help: "Time before the first nonempty text, reasoning or tool arguments. Not a deadline between tokens. Keep it below any outer watchdog." },
    { section: "Response recovery", id: "repetition-guard", label: "Stop repetitive output", value: `${onOff(p.repetitionGuard)} · ${origin("repetitionGuard")}${guardScope}`,
      help: "Stop sustained exact prose or invisible-character loops in text, reasoning or tool arguments. No extra retry budget." },
    { section: "Response recovery", id: "retry", label: "Retry after guard stops a request", value: retry,
      help: "Read-only. Pi owns retries: settings.json → retry.enabled and retry.maxRetries. User cancellation is never retried." },
    { section: "Web search and fetch", id: "web-fallback", label: "Try next web provider on failure", value: `${onOff(p.webFallback)} · ${origin("webFallback")}`,
      help: "When off, try only the first discovered 9router web provider. This applies to the web tools regardless of the selected chat model." },
  ];
}

export function configStatus(rows: ConfigRow[], model: SelectedModel | undefined, path: string, warning?: string) {
  return [`9Router user settings · ${modelName(model)}`, ...rows.filter(r => r.id !== "scope").map(r => `${r.label}: ${r.value}`), `Settings: ${path}`, ...(warning ? [warning] : [])].join("\n");
}
