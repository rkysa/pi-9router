import type { Api, Model, ProviderStreams } from "@earendil-works/pi-ai";
import { guardProviderStreams } from "./stream-guard.ts";
import { isRouterChat, toolFixFor, type SelectedModel } from "./routing.ts";
import { isRecord, preferences, type RouterSettings } from "./settings.ts";

/** Configure the real serializer per request, after Pi has applied models.json. Never persist compat in the catalog. */
export function configuredStreams(api: ProviderStreams, read: () => RouterSettings): ProviderStreams {
  function prepare(model: Model<Api>) {
    const settings = read();
    const enable = toolFixFor(settings, model).enabled;
    const target = enable ? { ...model, compat: { ...model.compat, supportsStrictMode: true } } : model;
    return { target, streams: guardProviderStreams(api, preferences(settings)) };
  }
  return {
    ...api,
    stream(model, context, opts) { const { target, streams } = prepare(model); return streams.stream(target, context, opts); },
    streamSimple(model, context, opts) { const { target, streams } = prepare(model); return streams.streamSimple(target, context, opts); },
  };
}

/** Pi can use its global adapter for models.json-only catalogs. Fill just the ordinary missing wire flag there. */
export function optionalToolFieldsPayload(payload: unknown, model: SelectedModel | undefined, settings: RouterSettings): unknown | undefined {
  if (!isRouterChat(model) || !isRecord(payload) || payload.model !== model.id || !Array.isArray(payload.tools) || !toolFixFor(settings, model).enabled) { return; }
  const needsFlag = (tool: unknown): tool is { type: "function"; function: Record<string, unknown> } =>
    isRecord(tool) && tool.type === "function" && isRecord(tool.function) && !Object.hasOwn(tool.function, "strict");
  if (!payload.tools.some(needsFlag)) { return; }
  return { ...payload, tools: payload.tools.map(tool => needsFlag(tool) ? { ...tool, function: { ...tool.function, strict: false } } : tool) };
}
