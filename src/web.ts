/** 9router's web endpoints: provider discovery, search and fetch, with provider fallback. */
import { isIP } from "node:net";
import { excerpt, bodySuffix, errorMessageOf, readCapped, withDeadline } from "./http.ts";
import { isRecord } from "./settings.ts";

/** 9router's documented ceiling for one search. */
export const MAX_SEARCH_RESULTS = 50;
/** One search or fetch attempt. Fetch providers render whole pages, so allow a generous minute before trying the next. */
export const WEB_REQUEST_TIMEOUT_MS = 60_000;
/** Listing providers is a local catalog read. */
export const WEB_DISCOVERY_TIMEOUT_MS = 15_000;
/** Discovered providers rarely change; reuse the list briefly instead of a second round trip per tool call. */
const WEB_MODELS_TTL_MS = 60_000;

export interface WebSearchArgs {
  /** Provider to use (e.g. "exa", "tavily"). If omitted, auto-selects with fallback. */
  model?: string;
  query: string;
  search_type: "web" | "news";
  /** Maximum number of results to return. Max: MAX_SEARCH_RESULTS */
  max_results?: number;
  country?: string | null;
  language?: string | null;
}

/**
 * Optional per-request transport options shared by every web helper.
 * `signal` cancels discovery, requests, and provider fallback;
 * `headers` are merged into the request headers (Authorization is only set
 * when an apiKey is provided).
 */
export interface WebRequestOptions {
  /** When false, use only the first discovered provider and surface its error. */
  fallback?: boolean;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Deadline for each search or fetch attempt (default WEB_REQUEST_TIMEOUT_MS); discovery never waits longer than this either. */
  timeoutMs?: number;
}

export interface WebFetchOptions extends WebRequestOptions {
  /** Provider to use (e.g. "jina/fetch"). If omitted, auto-selects with fallback. */
  model?: string;
}

export interface SearchResultCitation {
  provider: string | null;
  rank: number | null;
  retrieved_at: string | null;
}

export interface SearchResultMetadata {
  author: string | null;
  image_url: string | null;
  language: string | null;
  source_type: string | null;
}

export interface SearchResult {
  url: string;
  title: string | null;
  snippet: string | null;
  display_url: string | null;
  favicon_url: string | null;
  position: number | null;
  score: number | null;
  published_at: string | null;
  content: FetchContent | null;
  provider_raw: unknown | null;
  citation: SearchResultCitation | null;
  metadata: SearchResultMetadata | null;
}

/**
 * Chat-search providers return a synthesized answer object; dedicated
 * providers leave `answer` null. Older servers returned a plain string.
 */
export interface SearchAnswer {
  source: string | null;
  text: string | null;
  model: string | null;
}

export interface WebSearchResponse {
  query: string;
  provider: string;
  answer: string | SearchAnswer | null;
  results: SearchResult[];
}

export type WebKind = "webSearch" | "webFetch";

export interface WebModel {
  id: string;
  kind: WebKind;
  object: string;
  owned_by: string;
}

export interface WebModelsResponse {
  object: string;
  data: WebModel[];
}

export interface FetchUsage {
  fetch_cost_usd: number | null;
}

export interface FetchMetrics {
  response_time_ms: number | null;
  upstream_latency_ms: number | null;
}

export interface FetchContent {
  format: string | null;
  length: number | null;
  text: string | null;
}

export interface FetchMetadata {
  author: string | null;
  language: string | null;
  published_at: string | null;
}

export interface FetchResult {
  url: string;
  title: string | null;
  provider: string;
  content: FetchContent | null;
  metadata: FetchMetadata | null;
  usage?: FetchUsage;
  metrics?: FetchMetrics;
}

/**
 * Convert a web model id (e.g. "exa/search", "tavily/fetch") to the
 * provider name expected by /v1/search and /v1/fetch (e.g. "exa", "tavily").
 */
export function toProvider(modelId: string): string {
  const slash = modelId.indexOf("/");
  return slash === -1 ? modelId : modelId.slice(0, slash);
}

/**
 * Build request headers for 9router web endpoints.
 *
 * Caller-provided headers are always forwarded; an explicit non-empty apiKey
 * wins over a caller-provided Authorization, and an empty apiKey adds none
 * (so header-based auth or unauthenticated local mode keeps working).
 */
function buildHeaders(
  apiKey: string,
  options?: WebRequestOptions,
  json = false,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) { headers["Content-Type"] = "application/json"; }

  for (const [key, value] of Object.entries(options?.headers ?? {})) {
    if (apiKey && key.toLowerCase() === "authorization") { continue; }
    headers[key] = value;
  }

  if (apiKey) { headers.Authorization = `Bearer ${apiKey}`; }

  return headers;
}

/** One HTTP exchange with a deadline, a bounded body and a JSON result. `label` prefixes HTTP errors. */
async function requestJson(
  url: string,
  init: { method?: string; body?: string; headers: Record<string, string> },
  options: WebRequestOptions | undefined,
  timeoutMs: number,
  label = "",
): Promise<unknown> {
  return withDeadline(options?.signal, timeoutMs, async signal => {
    const response = await fetch(url, { ...init, signal });
    const text = await readCapped(response);
    if (!response.ok) { throw new Error(`${label}HTTP ${response.status}${bodySuffix(text)}`); }
    try { return JSON.parse(text) as unknown; }
    catch { throw new Error(`${label}invalid JSON response (HTTP ${response.status}): ${excerpt(text, 200)}`); }
  }, `${label}request`);
}

/** Throw the body's own `error` (sent with HTTP 200 by some providers), so fallback can move past it. */
function throwBodyError(data: Record<string, unknown>): void {
  if (data.error !== undefined && data.error !== null) { throw new Error(errorMessageOf(data.error) ?? "provider returned an error"); }
}

/**
 * Get available web models from 9router's /v1/models/web endpoint.
 * @param baseUrl - 9router base URL (e.g. http://localhost:20128/v1)
 * @param apiKey - 9router API key
 * @param kind - Optional filter by kind ("webSearch" or "webFetch")
 */
export async function get_web_models(
  baseUrl: string,
  apiKey: string,
  kind?: WebKind,
  options?: WebRequestOptions,
): Promise<WebModelsResponse> {
  const timeoutMs = Math.min(WEB_DISCOVERY_TIMEOUT_MS, options?.timeoutMs ?? Infinity);
  const data = await requestJson(`${baseUrl}/models/web`, { headers: buildHeaders(apiKey, options) }, options, timeoutMs, "get_web_models failed: ");
  if (!isRecord(data) || !Array.isArray(data.data)) { throw new Error("get_web_models failed: response has no data array"); }
  // Drop malformed entries here, so one bad entry never ends fallback early.
  const models = data.data.filter((m): m is WebModel => isRecord(m) && typeof m.id === "string" && m.id.trim() !== "" && (m.kind === "webSearch" || m.kind === "webFetch"));
  return { object: typeof data.object === "string" ? data.object : "list", data: kind ? models.filter(m => m.kind === kind) : models };
}

const webModelsCache = new Map<string, { at: number; models: WebModel[] }>();
const cacheKey = (baseUrl: string, apiKey: string, options?: WebRequestOptions) => `${baseUrl}\n${JSON.stringify(buildHeaders(apiKey, options))}`;

/** Forget discovered providers, e.g. after a router configuration change. Tests reset it between cases. */
export function clearWebModelsCache(): void {
  webModelsCache.clear();
}

/** Discovery for search and fetch, reused for WEB_MODELS_TTL_MS. Only successful lists are cached. */
async function discover(baseUrl: string, apiKey: string, kind: WebKind, options?: WebRequestOptions): Promise<WebModel[]> {
  const key = cacheKey(baseUrl, apiKey, options);
  const cached = webModelsCache.get(key);
  let models = cached && Date.now() - cached.at < WEB_MODELS_TTL_MS ? cached.models : undefined;
  if (!models) {
    models = (await get_web_models(baseUrl, apiKey, undefined, options)).data;
    const now = Date.now();
    for (const [stale, { at }] of webModelsCache) { if (now - at >= WEB_MODELS_TTL_MS) { webModelsCache.delete(stale); } }
    webModelsCache.set(key, { at: now, models });
  }
  return models.filter(m => m.kind === kind);
}

/**
 * Try each discovered provider in order until one succeeds. One place owns the policy: honor `fallback: false`,
 * never let cancellation advance to another provider, and report every provider's failure together.
 *
 * Deliberately not status-aware: every failure moves on and no provider is retried. A 9router 401/403 cannot be told
 * apart from an upstream provider's status passed through, and retrying a provider repeats a billed request.
 */
async function withProviderFallback<T>(
  baseUrl: string,
  apiKey: string,
  kind: WebKind,
  options: WebRequestOptions | undefined,
  attempt: (provider: string) => Promise<T>,
): Promise<T> {
  const models = await discover(baseUrl, apiKey, kind, options);
  const [first] = models;
  if (!first) {
    throw new Error(`No ${kind} providers available`);
  }
  // A list that fails completely may be stale: rediscover on the next call.
  const forget = () => webModelsCache.delete(cacheKey(baseUrl, apiKey, options));
  if (options?.fallback === false) {
    try { return await attempt(toProvider(first.id)); } catch (error) { forget(); throw error; }
  }

  const errors: string[] = [];
  for (const model of models) {
    // Cancellation must never trigger another provider attempt.
    options?.signal?.throwIfAborted();
    const provider = toProvider(model.id);
    try {
      return await attempt(provider); // NOSONAR: the next provider is only tried after this one fails
    } catch (err) {
      options?.signal?.throwIfAborted();
      errors.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  forget();
  throw new Error(`All ${kind} providers failed:\n${errors.join("\n")}`);
}

async function _do_search(
  baseUrl: string,
  apiKey: string,
  provider: string,
  args: WebSearchArgs,
  options?: WebRequestOptions,
): Promise<WebSearchResponse> {
  const body: Record<string, unknown> = {
    model: provider,
    query: args.query,
    search_type: args.search_type,
  };

  if (args.max_results !== undefined) { body.max_results = args.max_results; }
  if (args.country != null) { body.country = args.country; }
  if (args.language != null) { body.language = args.language; }

  const data = await requestJson(`${baseUrl}/search`, { method: "POST", headers: buildHeaders(apiKey, options, true), body: JSON.stringify(body) }, options, options?.timeoutMs ?? WEB_REQUEST_TIMEOUT_MS);
  if (!isRecord(data)) { throw new Error("search response is not a JSON object"); }
  throwBodyError(data);
  if (!Array.isArray(data.results)) { throw new TypeError("search response has no results array"); }
  const results = data.results.filter((r): r is SearchResult => isRecord(r) && typeof r.url === "string");
  if (data.results.length > 0 && results.length === 0) { throw new Error("search response has only malformed results"); }
  const { error: _, ...result } = data;
  return { ...result, results } as unknown as WebSearchResponse;
}

/**
 * Search the web via 9router's /v1/search endpoint.
 * If `args.model` is omitted, auto-discovers available webSearch providers
 * and retries each in order until one succeeds.
 */
export async function web_search(
  baseUrl: string,
  apiKey: string,
  args: WebSearchArgs,
  options?: WebRequestOptions,
): Promise<WebSearchResponse> {
  if (args.max_results !== undefined && args.max_results > MAX_SEARCH_RESULTS) {
    throw new Error(`max_results cannot exceed ${MAX_SEARCH_RESULTS}`);
  }

  options?.signal?.throwIfAborted();

  if (args.model) {
    return _do_search(baseUrl, apiKey, args.model, args, options);
  }
  return withProviderFallback(baseUrl, apiKey, "webSearch", options, provider => _do_search(baseUrl, apiKey, provider, args, options));
}

/** IPv4 ranges a web page fetch never needs: this machine, private networks, link-local (cloud metadata) and CGNAT. */
function isPrivateV4(address: string): boolean {
  const [a, b = -1] = address.split(".").map(Number);
  switch (a) {
    case 0: case 10: case 127: return true;
    case 100: return b >= 64 && b <= 127; // CGNAT, /10
    case 169: return b === 254; // link-local, /16
    case 172: return b >= 16 && b <= 31; // private, /12
    case 192: return b === 168; // private, /16
    default: return false;
  }
}

function isPrivateV6(address: string): boolean {
  const a = address.toLowerCase();
  if (a === "::" || a === "::1") { return true; }
  const mapped = /^::ffff:(.+)$/.exec(a)?.[1];
  if (mapped) {
    if (isIP(mapped) === 4) { return isPrivateV4(mapped); }
    // WHATWG URL writes ::ffff:127.0.0.1 as ::ffff:7f00:1
    const [hi = Number.NaN, lo = Number.NaN] = mapped.split(":").map(h => Number.parseInt(h, 16));
    return !Number.isNaN(hi) && !Number.isNaN(lo) && isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
}

/**
 * Only public http(s) pages. The model chooses this URL, possibly steered by an earlier page's text, so refuse local
 * files, this machine, private networks and cloud metadata addresses before 9router or its provider is asked.
 * Host names that merely resolve to private addresses are left to the fetch provider, which runs elsewhere.
 */
export function assertPublicHttpUrl(url: string): void {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(`web_fetch needs an absolute http(s) URL, got: ${excerpt(url, 200)}`); }
  const reject = () => { throw new Error(`web_fetch only fetches public http(s) URLs, not ${parsed.protocol}//${parsed.hostname}`); };
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { reject(); }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) { reject(); }
  const family = isIP(host);
  if ((family === 4 && isPrivateV4(host)) || (family === 6 && isPrivateV6(host))) { reject(); }
}

/** A page may have no content or no text, but what is present must be readable. */
function isFetchContent(content: unknown): boolean {
  if (content === undefined || content === null) { return true; }
  return isRecord(content) && (content.text === undefined || content.text === null || typeof content.text === "string");
}

async function _do_fetch(
  baseUrl: string,
  apiKey: string,
  provider: string,
  url: string,
  options?: WebRequestOptions,
): Promise<FetchResult> {
  const data = await requestJson(`${baseUrl}/web/fetch`, { method: "POST", headers: buildHeaders(apiKey, options, true), body: JSON.stringify({ model: provider, url }) }, options, options?.timeoutMs ?? WEB_REQUEST_TIMEOUT_MS);
  if (!isRecord(data)) { throw new Error("fetch response is not a JSON object"); }
  throwBodyError(data);
  if (typeof data.url !== "string") { throw new TypeError("fetch response has no url"); }
  if (!isFetchContent(data.content)) { throw new TypeError("fetch response has malformed content"); }
  const { error: _, ...result } = data;
  return result as unknown as FetchResult;
}

/**
 * Fetch and return the content of a single URL via 9router's /v1/web/fetch endpoint.
 * If `options.model` is omitted, auto-discovers available webFetch providers
 * and retries each in order until one succeeds.
 */
export async function web_fetch(
  baseUrl: string,
  apiKey: string,
  url: string,
  options?: WebFetchOptions,
): Promise<FetchResult> {
  assertPublicHttpUrl(url);
  options?.signal?.throwIfAborted();

  if (options?.model) {
    return _do_fetch(baseUrl, apiKey, options.model, url, options);
  }
  return withProviderFallback(baseUrl, apiKey, "webFetch", options, provider => _do_fetch(baseUrl, apiKey, provider, url, options));
}
