/** User preferences are separate from Pi credentials, model metadata and retry policy. */
export interface RouterSettings {
  toolFix?: Record<string, boolean>;
  antigravityPrompt?: boolean;
  firstContentTimeoutSeconds?: number | null;
  repetitionGuard?: boolean;
  webFallback?: boolean;
}

export const defaults = {
  antigravityPrompt: true,
  firstContentTimeoutSeconds: 240,
  repetitionGuard: true,
  webFallback: true,
} as const;
export const verifiedModel = "cx/gpt-6.2-astra";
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
  return families.some(family => family === id) || (id.length <= 256 && /^[\w@][\w@.:/+-]*$/.test(id) && !id.endsWith("/") && !id.includes("//"));
}

export function validTimeout(seconds: unknown): seconds is number {
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= maxTimeoutSeconds;
}

export function validateSettings(value: unknown): RouterSettings {
  if (!isRecord(value)) throw new Error("Expected a JSON object.");
  for (const [key, v] of Object.entries(value)) {
    switch (key) {
      case "toolFix":
        if (!isRecord(v) || !Object.entries(v).every(([id, enabled]) => validSelector(id) && typeof enabled === "boolean")) {
          throw new Error("Expected toolFix to map model IDs, cx/* or openai/* to booleans.");
        }
        break;
      case "firstContentTimeoutSeconds":
        if (v !== null && !validTimeout(v)) throw new Error(`Expected firstContentTimeoutSeconds to be 1–${maxTimeoutSeconds}, or null for off.`);
        break;
      case "antigravityPrompt": case "repetitionGuard": case "webFallback":
        if (typeof v !== "boolean") throw new Error(`Expected ${key} to be a boolean.`);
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

/** Pi already merges provider, model and modelOverrides compat. Never overwrite an explicit flag. */
export function toolFixFor(settings: RouterSettings, model?: SelectedModel): { enabled: boolean; source: string } {
  if (!isRouterChat(model)) return { enabled: false, source: "not a 9router Chat Completions model" };
  const compat = model.compat;
  if (compat && "supportsStrictMode" in compat && typeof compat.supportsStrictMode === "boolean") {
    return { enabled: compat.supportsStrictMode, source: "Pi model compat (models.json takes precedence)" };
  }
  const rules = settings.toolFix ?? {};
  const family = families.find(f => model.id.startsWith(f.slice(0, -1)));
  for (const key of [model.id, family]) {
    if (key && Object.hasOwn(rules, key)) return { enabled: rules[key], source: `user rule: ${key}` };
  }
  return model.id === verifiedModel ? { enabled: true, source: "verified model default" } : { enabled: false, source: "default" };
}
