/** Where 9router lives and how to authenticate with it. */
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { PROVIDER_ID } from "./routing.ts";
import { isRecord } from "./settings.ts";

export const DEFAULT_BASE_URL = "http://localhost:20128/v1";
export const API_KEY_ENV = "NINE_ROUTER_API_KEY";

/** Path to pi's global models.json (honors a relocated agent dir). */
export function modelsJsonPath(): string {
  return join(getAgentDir(), "models.json");
}

/** Ensure the OpenAI-compatible base URL ends with /v1. */
export function normalizeBaseUrl(url: string): string {
  let trimmed = url.trim();
  while (trimmed.endsWith("/")) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

/**
 * The 9router endpoint from models.json, for the rare paths where Pi has not resolved it. A missing file silently
 * means the default; an unreadable or malformed one also falls back, but says so.
 */
export function readBaseUrl(): { baseUrl: string; warning?: string } {
  let text: string;
  try { text = readFileSync(modelsJsonPath(), "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") { return { baseUrl: DEFAULT_BASE_URL }; }
    return { baseUrl: DEFAULT_BASE_URL, warning: `Cannot read ${modelsJsonPath()}: ${error instanceof Error ? error.message : String(error)}. 9router uses ${DEFAULT_BASE_URL}.` };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (error) { return { baseUrl: DEFAULT_BASE_URL, warning: `Invalid JSON in ${modelsJsonPath()}: ${error instanceof Error ? error.message : String(error)}. 9router uses ${DEFAULT_BASE_URL}.` }; }
  const providers = isRecord(parsed) && isRecord(parsed.providers) ? parsed.providers : undefined;
  const entry = providers?.[PROVIDER_ID];
  const raw = isRecord(entry) ? entry.baseUrl : undefined;
  return { baseUrl: typeof raw === "string" && raw.trim() ? normalizeBaseUrl(raw) : DEFAULT_BASE_URL };
}

export const resolveBaseUrl = (): string => readBaseUrl().baseUrl;

const LOOPBACK_NAMES = new Set(["localhost", "localhost.localdomain"]);

/** Loopback host names and literal addresses (127.0.0.0/8, ::1). */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (LOOPBACK_NAMES.has(host) || host.endsWith(".localhost")) { return true; }
  if (isIP(host) === 4) { return host.startsWith("127."); }
  return host === "::1";
}

/** True when credentials would cross the network unencrypted: plain http to anything but this machine. */
export function isInsecureRemote(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "http:" && !isLoopbackHost(url.hostname);
  } catch { return false; }
}

export interface RouterAuth { baseUrl: string; apiKey: string; headers: Record<string, string> }

/**
 * The endpoint, key and headers Pi resolved for this provider, the same ones chat requests use. Pi runs the provider's
 * own auth resolver (stored key, then NINE_ROUTER_API_KEY through Pi's injectable env), so nothing is read from
 * process.env here.
 */
export async function resolveRouterAuth(ctx: Pick<ExtensionContext, "modelRegistry">): Promise<RouterAuth> {
  const providerAuth = await ctx.modelRegistry.getProviderAuth(PROVIDER_ID);
  const baseUrl = normalizeBaseUrl(providerAuth?.auth.baseUrl ?? ctx.modelRegistry.getProvider(PROVIDER_ID)?.baseUrl ?? resolveBaseUrl());
  const headers = Object.fromEntries(
    Object.entries(providerAuth?.auth.headers ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  return { baseUrl, apiKey: providerAuth?.auth.apiKey ?? "", headers };
}
