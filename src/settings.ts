/** Persisted user preferences and their validation. Depends on nothing else in this package. */

/** Vendor prompts `/impersonate` can switch to. Kept here so the settings schema never imports a feature module. */
export const styles = ["codex", "claude", "antigravity"] as const;
export type ImpersonateStyle = typeof styles[number];
export type ImpersonateSetting = ImpersonateStyle | "off";

export function isImpersonateSetting(value: unknown): value is ImpersonateSetting {
  return value === "off" || styles.includes(value as ImpersonateStyle);
}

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
export type Preferences = Omit<RouterSettings, keyof typeof defaults> & {
  antigravityPrompt: boolean;
  firstContentTimeoutSeconds: number | null;
  repetitionGuard: boolean;
  webFallback: boolean;
  impersonate: ImpersonateSetting;
};
export const families = ["cx/*", "openai/*"] as const;
export type Family = typeof families[number];
export const maxTimeoutSeconds = 86_400;

export function preferences(settings: RouterSettings): Preferences {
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

const boolean = (key: string) => (v: unknown) => typeof v === "boolean" ? undefined : `Expected ${key} to be a boolean.`;

/** One validator per stored field: adding a setting means adding one entry here. Each returns an error or undefined. */
const validators: { [K in keyof Required<RouterSettings>]: (value: unknown) => string | undefined } = {
  toolFix: v => isRecord(v) && Object.entries(v).every(([id, enabled]) => validSelector(id) && typeof enabled === "boolean")
    ? undefined : "Expected toolFix to map model IDs, cx/* or openai/* to booleans.",
  firstContentTimeoutSeconds: v => v === null || validTimeout(v)
    ? undefined : `Expected firstContentTimeoutSeconds to be 1–${maxTimeoutSeconds}, or null for off.`,
  antigravityPrompt: boolean("antigravityPrompt"),
  repetitionGuard: boolean("repetitionGuard"),
  webFallback: boolean("webFallback"),
  impersonate: v => isImpersonateSetting(v) ? undefined : `Expected impersonate to be ${["off", ...styles].join(", ")}.`,
};

export function validateSettings(value: unknown): RouterSettings {
  if (!isRecord(value)) { throw new Error("Expected a JSON object."); }
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(validators, key)) { throw new Error("Unrecognized 9router setting; check the file before editing."); }
    const problem = validators[key as keyof RouterSettings](v);
    if (problem) { throw new Error(problem); }
  }
  return value as RouterSettings;
}
