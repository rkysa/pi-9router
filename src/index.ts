/**
 * pi-9router — native 9router provider for pi
 *
 * Registers 9router (an OpenAI-compatible routing proxy) as a native provider
 * using pi's built-in provider primitives only:
 *
 *   - auth.apiKey  -> /login 9router (interactive secret prompt, stored in auth.json)
 *   - fetchModels   -> dynamic discovery via GET {baseUrl}/models, persisted in
 *                      pi's models-store.json and restored when offline
 *   - openAICompletionsApi -> standard OpenAI Chat Completions streaming
 *
 * Endpoint configuration lives in pi's own models.json:
 *
 *   ~/.pi/agent/models.json
 *   {
 *     "providers": {
 *       "9router": {
 *         "baseUrl": "https://host/v1",
 *         "modelOverrides": { ... }
 *       }
 *     }
 *   }
 *
 * API key: /login 9router, or the NINE_ROUTER_API_KEY environment variable.
 *
 * This module only wires the pieces together; each concern lives in its own module.
 */

import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createProvider, openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { rewriteAgPayload } from "./ag-prompt.ts";
import { report } from "./command-helpers.ts";
import { registerConfig } from "./config-command.ts";
import { API_KEY_ENV, DEFAULT_BASE_URL, isInsecureRemote, readBaseUrl, resolveRouterAuth } from "./endpoint.ts";
import { registerImpersonation } from "./impersonate-command.ts";
import { fetchModels } from "./models.ts";
import { configuredStreams, optionalToolFieldsPayload } from "./router-requests.ts";
import { isAgRoute, isRouterChat, PROVIDER_ID, ROUTER_API, type SelectedModel } from "./routing.ts";
import { preferences, type RouterSettings } from "./settings.ts";
import { SettingsStore } from "./settings-store.ts";
import { registerWebTools } from "./web-tools.ts";

export { fetchModels, mapModel } from "./models.ts";

/** An API key must survive being pasted with a trailing newline, but never carry whitespace into a header. */
export function validApiKey(input: string): string {
  const key = input.trim();
  if (!key || /\s/.test(key)) { throw new Error("9router API key must be a non-empty value without spaces or line breaks."); }
  return key;
}

/** One request-payload rewrite: returns the replacement payload, or undefined to leave it unchanged. */
type PayloadRewrite = (payload: unknown, model: SelectedModel, settings: RouterSettings) => unknown;

export default function ninerouterExtension(pi: ExtensionAPI): void {
  const store = new SettingsStore(join(getAgentDir(), "9router-settings.json"));
  const provider = createProvider<"openai-completions">({
    id: PROVIDER_ID,
    name: "9router",
    baseUrl: DEFAULT_BASE_URL,
    auth: {
      apiKey: {
        name: "9router API key",
        async login(interaction) {
          const key = validApiKey(await interaction.prompt({
            type: "secret",
            message: "Enter your 9router API key (from the 9router dashboard)",
          }));
          return { type: "api_key", key };
        },
        async resolve({ ctx, credential }) {
          if (credential?.key) { return { auth: { apiKey: credential.key }, source: "stored API key" }; }
          const envKey = await ctx.env(API_KEY_ENV);
          if (envKey) { return { auth: { apiKey: envKey }, source: API_KEY_ENV }; }
          return undefined;
        },
      },
    },
    models: [],
    fetchModels,
    api: configuredStreams(openAICompletionsApi(), () => store.current()),
  });
  pi.registerProvider(provider);
  const hasNativeCatalog = () => provider.getModels().some(m => m.api === ROUTER_API);
  registerConfig(pi, store, hasNativeCatalog);
  registerImpersonation(pi, store);
  registerWebTools(pi, () => store.current());

  // Applied in order, each to the previous result. Pi's own adapter already serves native catalogs, so the
  // tool-field fill-in is only needed when Pi uses its global adapter for a models.json-only catalog.
  const rewrites: { applies(model: SelectedModel, settings: RouterSettings): boolean; rewrite: PayloadRewrite }[] = [
    { applies: (model, settings) => preferences(settings).antigravityPrompt && isAgRoute(model.id), rewrite: (payload, model) => rewriteAgPayload(payload, model) },
    { applies: () => !hasNativeCatalog(), rewrite: optionalToolFieldsPayload },
  ];
  pi.on("before_provider_request", (event, ctx) => {
    const model = ctx.model;
    if (!isRouterChat(model)) { return; }
    if (hasNativeCatalog() && !isAgRoute(model.id)) { return; } // nothing applies: skip the settings read
    const settings = store.current();
    let payload: unknown = event.payload, changed = false;
    for (const step of rewrites) {
      if (!step.applies(model, settings)) { continue; }
      const next = step.rewrite(payload, model, settings);
      if (next !== undefined) { payload = next; changed = true; }
    }
    return changed ? payload : undefined;
  });

  let warnedInsecure = false;
  pi.on("session_start", async (_event, ctx) => {
    const { warning } = store.load();
    if (warning) { report(ctx, warning, "warning"); }
    const endpoint = readBaseUrl();
    if (endpoint.warning) { report(ctx, endpoint.warning, "warning"); }
    if (warnedInsecure) { return; }
    try {
      const { baseUrl, apiKey } = await resolveRouterAuth(ctx);
      if (apiKey && isInsecureRemote(baseUrl)) {
        warnedInsecure = true;
        report(ctx, `9router: your API key is sent unencrypted to ${new URL(baseUrl).host}. Use https:// or a trusted tunnel for a remote router.`, "warning");
      }
    } catch { /* auth problems surface on the first request, with Pi's own message */ }
  });
}
