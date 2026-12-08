import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { modelName, selector, type ConfigRow, type RowId } from "./config-options.ts";
import { defaults, families, isRouterChat, validSelector, verifiedModel, type RouterSettings } from "./settings.ts";

/** A compact, grouped settings overlay. Reopen at the same row after a native Pi edit/cancel dialog. */
export async function pickRow(ctx: ExtensionCommandContext, rows: ConfigRow[], last: RowId, notice: string) {
  return ctx.ui.custom<RowId | undefined>((tui, theme, keys, done) => {
    let index = Math.max(0, rows.findIndex(r => r.id === last));
    return {
      capturesViewportInput: true,
      invalidate() {},
      handleInput(key: string) {
        if (keys.matches(key, "tui.select.cancel")) return done(undefined);
        if (keys.matches(key, "tui.select.confirm")) return done(rows[index].id);
        if (keys.matches(key, "tui.select.up")) index = (index + rows.length - 1) % rows.length;
        else if (keys.matches(key, "tui.select.down")) index = (index + 1) % rows.length;
        else return;
        tui.requestRender();
      },
      render(width: number) {
        const inner = Math.max(1, width - 2);
        const body: string[] = []; let selected = 0;
        const labelWidth = Math.max(1, Math.min(34, Math.floor(inner * 0.49)));
        rows.forEach((r, i) => {
          if (i === 0 || r.section !== rows[i - 1].section) body.push(theme.bold(r.section));
          if (i === index) selected = body.length;
          const line = `${i === index ? "› " : "  "}${truncateToWidth(r.label, labelWidth, "…", true)}  ${r.value}`;
          body.push(i === index ? theme.fg("accent", line) : line);
        });
        const page = Math.max(1, Math.min(body.length, Math.floor(tui.terminal.rows * 0.90) - 9));
        const start = Math.max(0, Math.min(selected - Math.floor(page / 2), body.length - page));
        const detail = wrapTextWithAnsi(rows[index].help, inner).slice(0, 3);
        return [theme.fg("accent", theme.bold("9Router settings · User")), `Selected model: ${modelName(ctx.model)}`, "",
          ...body.slice(start, start + page), "", ...detail.map(line => theme.fg("muted", line)),
          theme.fg("dim", notice), theme.fg("dim", "↑↓ Move · Enter Edit · Esc Close"),
        ].map(line => truncateToWidth(` ${line}`, width));
      },
    };
  }, { overlay: true, overlayOptions: { width: "92%", maxHeight: "95%", anchor: "center" }, blocked: { kind: "question", message: "9Router settings" } });
}

async function pickScope(ctx: ExtensionCommandContext, settings: RouterSettings): Promise<string | undefined> {
  const choices = new Map<string, string>();
  if (isRouterChat(ctx.model) && validSelector(ctx.model.id)) choices.set(`Current model · ${ctx.model.id}`, ctx.model.id);
  choices.set("All routed Codex models · cx/*", families[0]);
  choices.set("All routed OpenAI models · openai/*", families[1]);
  const other = "Choose a specific model or alias…";
  const picked = await ctx.ui.select("Apply the tool fix to which 9router models?", [...choices.keys(), other]);
  if (picked !== other) return picked && choices.get(picked);
  const known = new Set([verifiedModel, ...Object.keys(settings.toolFix ?? {}), ...ctx.modelRegistry.getAll().filter(isRouterChat).map(m => m.id)]);
  const enter = "Enter another model ID or alias…";
  const id = await ctx.ui.select("9router model or alias", [enter, ...[...known].filter(id => validSelector(id) && !id.includes("*")).sort()]);
  return id === enter ? await ctx.ui.input("Exact 9router model ID or alias", verifiedModel) : id;
}

/** Return the same tokens consumed by a quick command. Cancelling any picker yields no edit. */
export async function editRow(ctx: ExtensionCommandContext, row: ConfigRow, settings: RouterSettings): Promise<string[] | undefined> {
  let scope: string | undefined;
  if (row.id === "scope" || row.id === "tool-fix") {
    scope = row.id === "tool-fix" && isRouterChat(ctx.model) ? ctx.model.id : await pickScope(ctx, settings);
    scope = scope?.trim();
    if (!scope) return;
    // A literal alias named “current” is not the quick command’s current-model shortcut.
    scope = selector(scope === "current" ? "9router/current" : scope, ctx.model);
  }
  if (row.id === "retry") { ctx.ui.notify(`${row.value}\n${row.help}`, "info"); return; }
  if (row.id === "first-content-timeout") {
    const choice = await ctx.ui.select(row.label, ["Set duration…", "Off", `Use default (${defaults.firstContentTimeoutSeconds} seconds)`]);
    if (!choice) return;
    const value = choice === "Set duration…" ? await ctx.ui.input("Seconds until first content (e.g. 180s)", "180s") : choice === "Off" ? "off" : "default";
    return value?.trim() ? [row.id, value.trim()] : undefined;
  }
  const key = row.id === "scope" ? "tool-fix" : row.id;
  const inherit = scope ? "Inherit (remove this rule)" : "Use default";
  const choice = await ctx.ui.select(scope ? `Keep optional tool fields optional · ${scope}` : row.label, ["On", "Off", inherit]);
  if (choice) return [key, choice === inherit ? "default" : choice.toLowerCase(), ...(scope ? [scope === "current" ? "9router/current" : scope] : [])];
}
