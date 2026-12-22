import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, AssistantMessageEvent, Model, Api, ProviderStreams, StreamFunction } from "@earendil-works/pi-ai";
import { defaults } from "./settings.ts";

/** Fixed text: generated snippets must not influence pi's retry classifier. */
export const REPETITION_ERROR = "upstream_stream_read_error: sustained repetitive generation detected locally; response discarded";
export const FIRST_CONTENT_TIMEOUT_MS = defaults.firstContentTimeoutSeconds * 1000;
function timeoutError(seconds: number) {
  return `upstream_stream_read_error: no model content received within ${seconds} ${seconds === 1 ? "second" : "seconds"}; request cancelled locally`;
}
export const FIRST_CONTENT_TIMEOUT_ERROR = timeoutError(defaults.firstContentTimeoutSeconds);
const ENDED_WITHOUT_TERMINAL = "upstream_stream_read_error: stream ended without terminal event";
const CANCELLED = "Request cancelled";

/** Injectable scheduler for deterministic tests. */
type ScheduleDeadline = (callback: () => void, ms: number) => () => void;
const scheduleDeadline: ScheduleDeadline = (callback, ms) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

/** Characters of each block's tail kept for cycle detection. */
const WINDOW = 2048;
/** Shorter tail checked for zero-width cycles, which are never legitimate output. */
const INVISIBLE_WINDOW = 512;
/** A block must produce this much before an invisible cycle counts (filters short runs of U+200B). */
const MIN_CHARS_INVISIBLE = 1024;
/** Prose needs a full window and more history: genuine text repeats far more often than zero-width runs. */
const MIN_CHARS_PROSE = 4096;
/** Once a cycle appears it must persist this long, this many characters and this many deltas before tripping. */
const SUSTAIN_MS = 3000;
const SUSTAIN_CHARS = 256;
const SUSTAIN_DELTAS = 64;
/** Only short cycles qualify, and the window must contain at least this many repeats of one. */
const MAX_CYCLE_LENGTH = 64;
const MIN_CYCLE_REPEATS = 8;

/**
 * A stream-behavior detector, not a semantic judge. Classifies only exact short
 * cycles: unstructured prose, or U+200B/U+200C runs (literal or JSON escaped).
 * State is bounded and independent for each content block and event channel.
 */
export class StreamDegenerationDetector {
  private tail = "";
  private total = 0;
  private deltas = 0;
  private candidate?: { since: number; chars: number; deltas: number; pattern: string; kind: string };

  observe(delta: string, now: number): boolean {
    if (!delta) { return false; }
    this.total += delta.length;
    this.deltas++;
    this.tail = (this.tail + delta).slice(-WINDOW);
    let pattern: string | undefined;
    let kind = "invisible";
    if (this.total >= MIN_CHARS_INVISIBLE && this.tail.length >= INVISIBLE_WINDOW) {
      const unit = minimalCycle(this.tail.slice(-INVISIBLE_WINDOW));
      if (unit && isInvisibleCycle(unit)) { pattern = unit; }
    }
    if (!pattern && this.total >= MIN_CHARS_PROSE && this.tail.length === WINDOW) {
      const unit = minimalCycle(this.tail);
      // Deliberately exclude structural syntax, digits, newlines and punctuation
      // used in CSV/code/JSON. Genuine long repeated prose remains ambiguous.
      if (unit && /\p{L}/u.test(unit) && unit.includes(" ") && /^[\p{L}\p{M} .!?]+$/u.test(unit)) {
        pattern = unit;
        kind = "prose";
      }
    }
    if (!pattern) { this.candidate = undefined; return false; }
    // Chunk boundaries rotate the minimal cycle. Do not mix signatures.
    if (!this.candidate || this.candidate.kind !== kind || this.candidate.pattern.length !== pattern.length ||
        !(this.candidate.pattern + this.candidate.pattern).includes(pattern)) {
      this.candidate = { since: now, chars: this.total, deltas: this.deltas, pattern, kind };
      return false;
    }
    return now - this.candidate.since >= SUSTAIN_MS && this.total - this.candidate.chars >= SUSTAIN_CHARS &&
      this.deltas - this.candidate.deltas >= SUSTAIN_DELTAS;
  }
}

/** Reused by every call: minimalCycle is synchronous and never re-entered, and inputs never exceed WINDOW. */
const PREFIX_SCRATCH = new Uint16Array(WINDOW);

/** Prefix function: finds minimal period even when window size is not divisible by it. */
function minimalCycle(text: string): string | undefined {
  const prefix = PREFIX_SCRATCH;
  prefix[0] = 0;
  for (let i = 1; i < text.length; i++) {
    // Every index read here is below i, already written above: `?? 0` only satisfies the type checker.
    let j = prefix[i - 1] ?? 0;
    while (j > 0 && text[i] !== text[j]) { j = prefix[j - 1] ?? 0; }
    if (text[i] === text[j]) { j++; }
    prefix[i] = j;
  }
  const period = text.length - (prefix[text.length - 1] ?? 0);
  return period <= MAX_CYCLE_LENGTH && text.length >= period * MIN_CYCLE_REPEATS ? text.slice(0, period) : undefined;
}

function isInvisibleCycle(unit: string): boolean {
  if (/^[\u200b\u200c]+$/.test(unit)) { return true; }
  // A rotated raw-JSON cycle may begin/end midway through \u200b. Align a
  // repeated sample at an escape boundary before validating every character.
  const sample = unit.repeat(4);
  const first = sample.indexOf("\\");
  const last = sample.lastIndexOf("\\");
  return first >= 0 && last > first && /^(?:\\u200[bc]|[\u200b\u200c])+$/i.test(sample.slice(first, last));
}

/** One detector per content block and channel, reset at each block boundary. */
class RepetitionMonitor {
  private readonly detectors = new Map<string, StreamDegenerationDetector>();

  /** True when a content delta completes a sustained cycle. `now` is read only for content deltas. */
  observe(event: AssistantMessageEvent, now: () => number): boolean {
    switch (event.type) {
      case "start": this.detectors.clear(); return false;
      case "text_start": case "thinking_start": case "toolcall_start": case "text_end": case "thinking_end": case "toolcall_end":
        this.detectors.delete(`${event.type.replace(/_(start|end)$/, "_delta")}:${event.contentIndex}`);
        return false;
      case "text_delta": case "thinking_delta": case "toolcall_delta": {
        const key = `${event.type}:${event.contentIndex}`;
        let detector = this.detectors.get(key);
        if (!detector) { detector = new StreamDegenerationDetector(); this.detectors.set(key, detector); }
        return detector.observe(event.delta, now());
      }
      default: return false;
    }
  }
}

type ContentDelta = Extract<AssistantMessageEvent, { type: "text_delta" | "thinking_delta" | "toolcall_delta" }>;
const isContentDelta = (event: AssistantMessageEvent): event is ContentDelta =>
  event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta";

type TerminalEvent = Extract<AssistantMessageEvent, { type: "done" | "error" }>;
const isTerminalEvent = (event: AssistantMessageEvent): event is TerminalEvent => event.type === "done" || event.type === "error";

/** A zero-usage assistant message for failures that happen before the adapter produced one. */
function emptyMessage(model: Model<Api>, timestamp: number): AssistantMessage {
  return {
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, timestamp, stopReason: "error",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
}

/** Wrap both native entry points once; retain the adapter's parsing and hooks. */
export function guardProviderStreams(
  api: ProviderStreams,
  { firstContentTimeoutSeconds = defaults.firstContentTimeoutSeconds, repetitionGuard = defaults.repetitionGuard,
    now = () => performance.now(), schedule = scheduleDeadline }: {
    firstContentTimeoutSeconds?: number | null; repetitionGuard?: boolean; now?: () => number; schedule?: ScheduleDeadline;
  } = {},
): ProviderStreams {
  function wrap<T extends StreamFunction>(stream: T): T {
    return ((model, context, options) => {
      // Preserve synchronous setup failures (e.g. missing authentication).
      const controller = new AbortController();
      const parent = options?.signal;
      const output = createAssistantMessageEventStream();
      const startedAt = Date.now();
      let partial: AssistantMessage | undefined;
      let terminal = false;
      let cancelDeadline: (() => void) | undefined;

      /** Every terminal error goes through here: user cancellation always reports "aborted". */
      const stopReason = () => parent?.aborted ? "aborted" as const : "error" as const;
      const errorEvent = (base: AssistantMessage, errorMessage: string) => {
        const reason = stopReason();
        return { type: "error" as const, reason, error: { ...base, stopReason: reason, errorMessage } };
      };

      const cleanup = () => {
        cancelDeadline?.();
        cancelDeadline = undefined;
        parent?.removeEventListener("abort", abort);
      };
      const failImmediately = (errorMessage: string) => {
        if (terminal) { return; }
        terminal = true;
        cleanup();
        // Snapshot before abort: an uncooperative adapter may keep mutating its
        // message after the public result has settled. Never expose that alias.
        const event = errorEvent(partial ? structuredClone(partial) : emptyMessage(model, startedAt), parent?.aborted ? CANCELLED : errorMessage);
        controller.abort(parent?.aborted ? parent.reason : new Error(event.error.errorMessage));
        output.push(event);
        output.end();
      };
      const abort = () => failImmediately(CANCELLED);
      if (parent?.aborted) { abort(); }
      else { parent?.addEventListener("abort", abort, { once: true }); }
      // Arm before native setup, not after HTTP headers or an SSE start event.
      if (!terminal && firstContentTimeoutSeconds !== null) {
        cancelDeadline = schedule(() => failImmediately(timeoutError(firstContentTimeoutSeconds)), firstContentTimeoutSeconds * 1000);
      }
      let inner;
      try { inner = stream(model, context, { ...options, signal: controller.signal }); }
      catch (error) { cleanup(); throw error; }

      const monitor = repetitionGuard ? new RepetitionMonitor() : undefined;
      let tripped = false;
      const finish = (event: AssistantMessageEvent) => { terminal = true; output.push(event); };
      /** A tripped response is discarded: report the fixed repetition error, never the generated text's own outcome. */
      const trippedEvent = (message: AssistantMessage) =>
        errorEvent({ ...message, content: structuredClone(message.content) }, parent?.aborted ? CANCELLED : REPETITION_ERROR);

      /** Pass one non-terminal event on, unless the response has been discarded. */
      const relay = (event: Exclude<AssistantMessageEvent, TerminalEvent>) => {
        partial = event.partial;
        if (tripped) { return; }
        // Only actual content disarms the first-content deadline. Start,
        // empty deltas, response headers and SSE comments do not qualify.
        if (isContentDelta(event) && event.delta.length > 0) { cancelDeadline?.(); cancelDeadline = undefined; }
        if (monitor?.observe(event, now) && !parent?.aborted) {
          tripped = true;
          controller.abort(new Error(REPETITION_ERROR));
          return;
        }
        output.push(event);
      };
      const settle = (event: TerminalEvent) => {
        const message = event.type === "done" ? event.message : event.error;
        finish(tripped ? trippedEvent(message) : event);
      };
      const settleWithoutTerminal = () => {
        if (!partial) { throw new Error(ENDED_WITHOUT_TERMINAL); }
        finish(tripped ? trippedEvent(partial) : errorEvent(partial, ENDED_WITHOUT_TERMINAL));
      };
      // Native adapter normally emits its own setup error, but ensure result()
      // still settles if a custom stream unexpectedly throws before start.
      const settleThrown = (error: unknown) =>
        finish(partial && tripped ? trippedEvent(partial) : errorEvent(partial ?? emptyMessage(model, Date.now()), String(error)));

      const pump = async () => {
        for await (const event of inner) {
          if (terminal) { return; } // late events after deadline/cancellation are discarded
          if (isTerminalEvent(event)) { settle(event); return; }
          relay(event);
        }
        if (!terminal) { settleWithoutTerminal(); }
      };
      void (async () => {
        try { await pump(); }
        catch (error) { if (!terminal) { settleThrown(error); } }
        finally { cleanup(); output.end(); }
      })();
      return output;
    }) as T;
  }
  return { ...api, stream: wrap(api.stream.bind(api)), streamSimple: wrap(api.streamSimple.bind(api)) };
}
