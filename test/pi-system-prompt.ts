/**
 * Pi's real prompt builder, used to check the prompt Pi actually renders. It is not a public export, so this reaches
 * into the dev dependency's dist; one helper keeps that internal path in one place, with a clear error if Pi moves it.
 */
const BUILDER = "../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";

type Builder = (o: object) => string;
let cached: Builder | undefined;

export async function loadBuildSystemPrompt(): Promise<Builder> {
  if (cached) return cached;
  let module: { buildSystemPrompt?: unknown };
  try { module = await import(new URL(BUILDER, import.meta.url).href) as typeof module; }
  catch (error) { throw new Error(`Pi's system prompt builder moved (${BUILDER}); update test/pi-system-prompt.ts. ${error instanceof Error ? error.message : ""}`); }
  if (typeof module.buildSystemPrompt !== "function") throw new Error(`Pi no longer exports buildSystemPrompt from ${BUILDER}; update test/pi-system-prompt.ts.`);
  cached = module.buildSystemPrompt as Builder;
  return cached;
}
