import { isImpersonateSetting, type ImpersonateSetting } from "./impersonate.ts";

/** User preferences are separate from Pi credentials, model metadata and retry policy. */
export interface RouterSettings {
  toolFix?: Record<string, boolean>;
  antigravityPrompt?: boolean;
  firstContentTimeoutSeconds?: number | null;
  repetitionGuard?: boolean;
  webFallback?: boolean;
  impersonate?: ImpersonateSetting;
}

export const defaults = {
  antigravityPrompt: true,
  firstContentTimeoutSeconds: 240,
  repetitionGuard: true,
  webFallback: true,
  impersonate: "off" as ImpersonateSetting,
} as const;
export const families = ["cx/*", "openai/*"] as const;
export const maxTimeoutSeconds = 86_400;

export function preferences(settings: RouterSettings) {
  return { ...defaults, ...settings };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Only the two documented families are globs. All other selectors match a literal route ID. */
export function validSelector(id: string): boolean {
  return families.some(family => family === id) || (id.length <= 256 && /^[\w@][\w@.:/+-]*(?:\[[\w.-]+\])?$/.test(id) && !id.endsWith("/") && !id.includes("//"));
}

export function validTimeout(seconds: unknown): seconds is number {
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= maxTimeoutSeconds;
}

export function validateSettings(value: unknown): RouterSettings {
  if (!isRecord(value)) { throw new Error("Expected a JSON object."); }
  for (const [key, v] of Object.entries(value)) {
    switch (key) {
      case "toolFix":
        if (!isRecord(v) || !Object.entries(v).every(([id, enabled]) => validSelector(id) && typeof enabled === "boolean")) {
          throw new Error("Expected toolFix to map model IDs, cx/* or openai/* to booleans.");
        }
        break;
      case "firstContentTimeoutSeconds":
        if (v !== null && !validTimeout(v)) { throw new Error(`Expected firstContentTimeoutSeconds to be 1–${maxTimeoutSeconds}, or null for off.`); }
        break;
      case "antigravityPrompt": case "repetitionGuard": case "webFallback":
        if (typeof v !== "boolean") { throw new Error(`Expected ${key} to be a boolean.`); }
        break;
      case "impersonate":
        if (!isImpersonateSetting(v)) { throw new Error("Expected impersonate to be off, codex, claude or antigravity."); }
        break;
      default: throw new Error("Unrecognized 9router setting; check the file before editing.");
    }
  }
  return value as RouterSettings;
}

export interface SelectedModel { provider: string; api: string; id: string; compat?: object }
export function isRouterChat(model?: SelectedModel): model is SelectedModel {
  return model?.provider === "9router" && model.api === "openai-completions";
}

export function routeFamily(id: string) {
  return families.find(pattern => id.length >= pattern.length && id.startsWith(pattern.slice(0, -1)));
}

export function savedToolRule(s: RouterSettings, id: string) {
  return s.toolFix && Object.hasOwn(s.toolFix, id) ? s.toolFix[id] : undefined;
}

/** Shared by request handling and the panel's preview of what resetting a model will do. */
export function familyToolFix(s: RouterSettings, family?: typeof families[number]) {
  if (!family) { return { enabled: false, source: "no rule for this route" }; }
  const saved = savedToolRule(s, family);
  return saved === undefined ? { enabled: true, source: `default for ${family}` } : { enabled: saved, source: `your rule for ${family}` };
}

/** Pi already merges provider, model and modelOverrides compat. Never overwrite an explicit flag. */
export function toolFixFor(settings: RouterSettings, model?: SelectedModel): { enabled: boolean; source: string; managedByPi?: true } {
  if (!isRouterChat(model)) { return { enabled: false, source: "not a 9router Chat Completions model" }; }
  const compat = model.compat;
  if (compat && "supportsStrictMode" in compat && typeof compat.supportsStrictMode === "boolean") {
    return { enabled: compat.supportsStrictMode, source: "set in models.json", managedByPi: true };
  }
  const exact = savedToolRule(settings, model.id);
  return exact === undefined ? familyToolFix(settings, routeFamily(model.id)) : { enabled: exact, source: `your rule for ${model.id}` };
}
