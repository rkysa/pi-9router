/** 9router model discovery: GET {baseUrl}/models, mapped to Pi chat models. */
import type { Model, RefreshModelsContext, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { normalizeBaseUrl, resolveBaseUrl } from "./endpoint.ts";
import { bodySuffix, readCapped, withDeadline } from "./http.ts";
import { PROVIDER_ID, ROUTER_API } from "./routing.ts";
import { isRecord } from "./settings.ts";

const FALLBACK_CONTEXT_WINDOW = 128000;
const FALLBACK_MAX_TOKENS = 4096;
/** Discovery of a local or remote router should take seconds; a hung one must not stall Pi's model refresh. */
export const DISCOVERY_TIMEOUT_MS = 15_000;
/** Fallback only when 9router omits capabilities.reasoning: model-name fragments of known reasoning families. */
const REASONING_ID_HINTS = /r1|reasoner|o1|o3|o4|gemini|thinking|flash/i;

interface RouterCapabilities {
  reasoning?: boolean;
  vision?: boolean;
  contextWindow?: number;
  maxOutput?: number;
  thinkingFormat?: string;
  thinkingCanDisable?: boolean;
}

export interface RouterModel {
  id?: string;
  name?: string;
  capabilities?: RouterCapabilities;
  [key: string]: unknown;
}

function toTokenCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const count = Math.floor(value);
    return count > 0 ? count : undefined;
  }
  if (typeof value !== "string") { return undefined; }
  const normalized = value.replaceAll(",", "").trim();
  const n = Math.floor(Number(normalized));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const CONTEXT_KEYS = [
  "contextWindow",
  "context_window",
  "context_length",
  "contextLength",
  "max_context_length",
  "max_context_window",
  "maxModelLen",
  "max_model_len",
];

const MAX_TOKENS_KEYS = [
  "maxTokens",
  "max_tokens",
  "max_output_tokens",
  "maxOutputTokens",
  "max_completion_tokens",
  "maxCompletionTokens",
];

function firstTokenCount(entry: RouterModel, keys: string[]): number | undefined {
  for (const key of keys) {
    const count = toTokenCount(entry[key]);
    if (count !== undefined) { return count; }
  }
  return undefined;
}

/** Router levels describe accepted reasoning_effort values, not backend wire formats. */
function thinkingLevelMap(entry: RouterModel): ThinkingLevelMap | undefined {
  const advertised = Array.isArray(entry.thinking_levels)
    ? entry.thinking_levels.filter((level): level is string => typeof level === "string")
    : [];
  const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
  if (!advertised.length) {
    return entry.capabilities?.thinkingCanDisable === false ? { off: null } : undefined;
  }
  const mapping: ThinkingLevelMap = {};
  for (const level of levels) {
    const wireValue = level === "off" ? "none" : level;
    mapping[level] = advertised.includes(wireValue) ? wireValue : null;
  }
  // Binary backends advertise "thinking" rather than a numeric effort tier.
  if (advertised.includes("thinking") && !levels.some((level) => level !== "off" && mapping[level])) {
    mapping.high = "high"; // 9router normalizes any enabled effort to binary thinking.
  }
  if (entry.capabilities?.thinkingCanDisable === false) { mapping.off = null; }
  // Unknown future-only levels must not leave pi with zero selectable levels.
  return Object.values(mapping).some((value) => value !== null) ? mapping : undefined;
}

export function mapModel(entry: RouterModel, baseUrl: string): Model<"openai-completions"> {
  const id = typeof entry.id === "string" ? entry.id : "";
  const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : id;
  const caps = entry.capabilities;

  const contextWindow =
    toTokenCount(caps?.contextWindow) ??
    firstTokenCount(entry, CONTEXT_KEYS) ??
    FALLBACK_CONTEXT_WINDOW;

  const maxTokens = Math.min(
    toTokenCount(caps?.maxOutput) ??
    firstTokenCount(entry, MAX_TOKENS_KEYS) ??
    FALLBACK_MAX_TOKENS,
    contextWindow,
  );

  const isReasoning = typeof caps?.reasoning === "boolean" ? caps.reasoning : REASONING_ID_HINTS.test(id);

  const input: ("text" | "image")[] = caps?.vision ? ["text", "image"] : ["text"];

  return {
    id,
    name,
    api: ROUTER_API,
    provider: PROVIDER_ID,
    baseUrl,
    reasoning: isReasoning,
    thinkingLevelMap: isReasoning ? thinkingLevelMap(entry) : undefined,
    input,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens,
    compat: {
      maxTokensField: "max_tokens",
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      // 9router translates this OpenAI envelope into the backend's thinkingFormat.
      thinkingFormat: "openai",
    },
  };
}

const isListedModel = (entry: unknown): entry is RouterModel & { id: string } =>
  isRecord(entry) && typeof entry.id === "string" && entry.id.trim() !== "";

export async function fetchModels(context: RefreshModelsContext): Promise<readonly Model<"openai-completions">[]> {
  const baseUrl = normalizeBaseUrl(context.baseUrl ?? resolveBaseUrl());
  const headers: Record<string, string> = { Accept: "application/json" };

  const credential = context.credential;
  const key = credential && credential.type === "api_key" ? credential.key : undefined;
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  const payload = await withDeadline(context.signal, DISCOVERY_TIMEOUT_MS, async signal => {
    const response = await fetch(`${baseUrl}/models`, { headers, signal });
    const body = await readCapped(response);
    if (!response.ok) { throw new Error(`9router discovery failed: HTTP ${response.status}${bodySuffix(body)}`); }
    try { return JSON.parse(body) as unknown; }
    catch { throw new Error("9router discovery failed: the /models response is not JSON"); }
  }, "9router discovery");
  const entries = isRecord(payload) && Array.isArray(payload.data) ? payload.data : [];
  // One malformed entry must not discard the whole catalog.
  return entries.filter(isListedModel).map((entry) => mapModel(entry, baseUrl));
}
