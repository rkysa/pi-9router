import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type ReportLevel = "info" | "warning" | "error";

/**
 * Show a message without touching the model's transcript. Without a UI (print or JSON mode) Pi turns notify
 * into a no-op, so diagnostics go to stderr instead, keeping JSON stdout clean.
 */
export function report(ctx: Pick<ExtensionContext, "hasUI" | "ui">, text: string, level: ReportLevel = "info"): void {
  if (ctx.hasUI) { ctx.ui.notify(text, level); }
  else { process.stderr.write(`${text}\n`); }
}

/** Slash-command completions for a fixed list of choices. */
export function completions(choices: readonly string[], prefix: string): { value: string; label: string }[] | null {
  const hits = choices.filter(value => value.startsWith(prefix)).map(value => ({ value, label: value }));
  return hits.length ? hits : null;
}
