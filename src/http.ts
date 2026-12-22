/** Small HTTP helpers shared by model discovery and the web client. */
import { isRecord } from "./settings.ts";

/** Upper bound for any 9router response body read into memory. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Upstream error bodies can be whole HTML pages; keep only this many characters of one. */
const MAX_ERROR_CHARS = 500;

const seconds = (ms: number) => ms < 1000 ? `${ms}ms` : `${Math.round(ms / 1000)}s`;

/**
 * Run `request` with a deadline of its own, separate from the caller's cancellation. A missed deadline becomes an
 * ordinary failure ("request timed out after 60s") that provider fallback may move past; caller cancellation still
 * propagates unchanged, so it never triggers another attempt.
 */
export async function withDeadline<T>(parent: AbortSignal | undefined, ms: number, request: (signal: AbortSignal) => Promise<T>, label = "request"): Promise<T> {
  parent?.throwIfAborted();
  const timeout = AbortSignal.timeout(ms);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  try {
    return await request(signal);
  } catch (error) {
    if (timeout.aborted && !parent?.aborted) { throw new Error(`${label} timed out after ${seconds(ms)}`); }
    throw error;
  }
}

/** Read a body as text, refusing anything over `max` bytes before it is buffered. */
export async function readCapped(response: Response, max = MAX_RESPONSE_BYTES): Promise<string> {
  const tooLarge = () => new Error(`response larger than ${max / (1024 * 1024)} MiB`);
  if (Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) { return ""; }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) { break; }
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** The message of a `{ error: { message } }`, `{ error: "…" }` or `{ message }` body, or undefined. */
export function errorMessageOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) { return value; }
  if (!isRecord(value)) { return undefined; }
  if (typeof value.message === "string" && value.message.trim()) { return value.message; }
  return value.error === undefined ? undefined : errorMessageOf(value.error);
}

/** One short line describing an error body: its JSON message when it has one, else its collapsed text. */
export function excerpt(body: string, max = MAX_ERROR_CHARS): string {
  let text = body;
  try { text = errorMessageOf(JSON.parse(body)) ?? body; } catch { /* not JSON: use the raw text */ }
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** ` — <excerpt>` for an HTTP error message, or nothing for an empty body. */
export const bodySuffix = (body: string): string => body.trim() ? ` — ${excerpt(body)}` : "";
