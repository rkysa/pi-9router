import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssistantMessageEventStream, isRetryableAssistantError, normalizeContext } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, ProviderStreams } from "@earendil-works/pi-ai";
import { mapModel } from "../src/index.ts";
import { configuredStreams, optionalToolFieldsPayload } from "../src/router-requests.ts";
import { guardProviderStreams } from "../src/stream-guard.ts";
import { verifiedModel, type RouterSettings } from "../src/settings.ts";

const model = mapModel({ id: verifiedModel }, "http://localhost/v1");
const context = normalizeContext({ messages: [] });
test("native stream and streamSimple resolve current rules at request time without mutating or caching model compat", async () => {
  const flags: unknown[] = [];
  const stream: ProviderStreams["stream"] = m => {
    flags.push(m.compat && "supportsStrictMode" in m.compat ? m.compat.supportsStrictMode : undefined);
    const inner = createAssistantMessageEventStream(); inner.end(); return inner;
  };
  let settings: RouterSettings = {};
  const api = configuredStreams({ stream, streamSimple: stream }, () => settings);
  for (const entry of ["stream", "streamSimple"] as const) {
    settings = {}; await api[entry](model, context).result();
    settings = { toolFix: { "cx/*": false } }; await api[entry](model, context).result();
    await api[entry]({ ...model, compat: { supportsStrictMode: true } }, context).result();
    settings = {}; await api[entry]({ ...model, compat: { supportsStrictMode: false } }, context).result();
    await api[entry]({ ...model, provider: "openai-codex" }, context).result();
  }
  assert.deepEqual(flags, Array.from({length: 2}, () => [true, undefined, true, false, undefined]).flat());
  assert.equal(Object.hasOwn(model.compat!, "supportsStrictMode"), false);
});

test("custom-only fallback changes only missing flags on function tools, never schema or explicit flags", () => {
  const f = { name: "delegate", parameters: { type: "object", properties: { task: { type: "string" }, extra: { type: "number" } }, required: ["task"] } };
  const tools = [{ type: "function", function: f }, ...[true, false, null].map(strict => ({ type: "function", function: { ...f, strict } })), { type: "custom", custom: {} }];
  const body = { model: model.id, messages: [], tools };
  const changed = optionalToolFieldsPayload(body, model, {}) as typeof body;
  assert.deepEqual(changed.tools[0], { type: "function", function: { ...f, strict: false } });
  assert.equal(Object.hasOwn(f, "strict"), false); assert.equal(changed.messages, body.messages);
  assert.ok(changed.tools.slice(1).every((t, i) => t === body.tools[i + 1]));
  assert.equal(optionalToolFieldsPayload(changed, model, {}), undefined);
  assert.equal(optionalToolFieldsPayload({ ...body, model: "unrelated" }, model, {}), undefined);
  assert.equal(optionalToolFieldsPayload(body, { ...model, provider: "openai" }, {}), undefined);
  assert.equal(optionalToolFieldsPayload(body, { ...model, compat: { supportsStrictMode: false } }, {}), undefined);
});

test("custom first-content deadline and off are independent of repetition and user cancellation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const repetitionGuard of [true, false]) {
    for (const seconds of [null, 5]) {
      const inner = createAssistantMessageEventStream(); const source = () => inner;
      const parent = new AbortController(); let childSignal: AbortSignal | undefined;
      const api = guardProviderStreams({ stream: (m,c,o) => { childSignal = o?.signal; return source(); }, streamSimple: source }, { firstContentTimeoutSeconds: seconds, repetitionGuard });
      const output = api.stream(model, context, { signal: parent.signal });
      t.mock.timers.tick(seconds === null ? 500_000 : 4999);
      assert.equal(childSignal?.aborted, false);
      if (seconds === null) parent.abort(); else t.mock.timers.tick(1);
      const result = await output.result(); assert.equal(childSignal?.aborted, true);
      assert.equal(isRetryableAssistantError(result), seconds !== null);
      if (seconds !== null) assert.match(result.errorMessage!, /within 5 seconds/);
      inner.end();
    }
  }
});

test("disabled repetition detector does no per-delta analysis; same loop trips with timeout off and repetition enabled", async () => {
  for (const repetitionGuard of [false, true]) {
    let clock = 0;
    const stream: ProviderStreams["stream"] = () => {
      const s = createAssistantMessageEventStream();
      const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], timestamp: 1, stopReason: "stop", usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { ...model.cost, total: 0 } } };
      for (let i = 0; i < 180; i++) s.push({ type: "text_delta", contentIndex: 0, partial: message, delta: "repeat. ".repeat(16) });
      s.push({ type: "done", reason: "stop", message }); s.end(); return s;
    };
    const api = guardProviderStreams({ stream, streamSimple: stream }, { repetitionGuard, firstContentTimeoutSeconds: null, now: () => clock += 100 });
    const result = await api.stream(model, context).result(); assert.equal(result.stopReason, repetitionGuard ? "error" : "stop");
    assert.equal(clock > 0, repetitionGuard);
  }
});
