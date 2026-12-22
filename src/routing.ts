/** Which models belong to this provider, and which tool-call compatibility rule applies to each. */
import { families, type Family, type RouterSettings } from "./settings.ts";

/** Public, user-visible identifiers: the models.json key, `/login 9router` and the `9router/` model prefix. */
export const PROVIDER_ID = "9router";
export const ROUTER_API = "openai-completions";

export interface SelectedModel { provider: string; api: string; id: string; compat?: object }

/** A 9router chat model served through the OpenAI Chat Completions adapter. */
export function isRouterChat(model?: SelectedModel): model is SelectedModel {
  return model?.provider === PROVIDER_ID && model.api === ROUTER_API;
}

/** Antigravity routes, the only ones the AG prompt workaround touches. */
export const isAgRoute = (id: string): boolean => id.startsWith("ag/");

/** `9router/cx/x` and `cx/x` name the same route. */
export const stripProviderPrefix = (id: string): string => id.replace(/^9router\//, "");

export function routeFamily(id: string): Family | undefined {
  return families.find(pattern => id.length >= pattern.length && id.startsWith(pattern.slice(0, -1)));
}

export function savedToolRule(s: RouterSettings, id: string): boolean | undefined {
  return s.toolFix && Object.hasOwn(s.toolFix, id) ? s.toolFix[id] : undefined;
}

export interface ToolFix { enabled: boolean; source: string; managedByPi?: true }

/** Shared by request handling and the panel's preview of what resetting a model will do. */
export function familyToolFix(s: RouterSettings, family?: Family): ToolFix {
  if (!family) { return { enabled: false, source: "no rule for this route" }; }
  const saved = savedToolRule(s, family);
  return saved === undefined ? { enabled: true, source: `default for ${family}` } : { enabled: saved, source: `your rule for ${family}` };
}

/** Pi already merges provider, model and modelOverrides compat. Never overwrite an explicit flag. */
export function toolFixFor(settings: RouterSettings, model?: SelectedModel): ToolFix {
  if (!isRouterChat(model)) { return { enabled: false, source: "not a 9router Chat Completions model" }; }
  const compat = model.compat;
  if (compat && "supportsStrictMode" in compat && typeof compat.supportsStrictMode === "boolean") {
    return { enabled: compat.supportsStrictMode, source: "set in models.json", managedByPi: true };
  }
  const exact = savedToolRule(settings, model.id);
  return exact === undefined ? familyToolFix(settings, routeFamily(model.id)) : { enabled: exact, source: `your rule for ${model.id}` };
}
