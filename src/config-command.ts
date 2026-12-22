import { getAgentDir, SettingsManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { completions, report } from "./command-helpers.ts";
import { applyEdit, commandChoices, configRows, configStatus, describeEdit, help, parseArgs, type SettingEdit } from "./config-options.ts";
import { showConfigPanel, type PanelSnapshot } from "./config-panel.ts";
import { toolFixFor } from "./routing.ts";
import type { SettingsSource } from "./settings-store.ts";

function retryLabel(ctx: ExtensionCommandContext) {
  // Read Pi's own merged disk settings, respecting project trust. Do not implement another retry loop.
  const piSettings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });
  if (piSettings.drainErrors().length) { return "Follow Pi (could not read its retry settings)"; }
  const policy = piSettings.getRetrySettings();
  return policy.enabled ? `Follow Pi · up to ${policy.maxRetries} ${policy.maxRetries === 1 ? "retry" : "retries"}` : "Follow Pi · retries disabled";
}

export function registerConfig(pi: ExtensionAPI, store: SettingsSource, nativeCatalog: () => boolean): void {
  pi.registerCommand("9router-config", {
    description: "Configure 9router model compatibility, response guards and web fallback (status | set | help)",
    getArgumentCompletions: prefix => completions(commandChoices, prefix),
    async handler(input, ctx) {
      const args = input.trim() ? input.trim().split(/\s+/) : [];
      const snapshot = (): PanelSnapshot => {
        const { settings, warning } = store.load();
        return { settings, warning, rows: configRows(settings, ctx.model, retryLabel(ctx), nativeCatalog()) };
      };
      const status = () => {
        const { rows, warning } = snapshot();
        return configStatus(rows, ctx.model, store.path, warning);
      };
      const save = (edit: SettingEdit) => {
        store.update(s => applyEdit(edit, s));
        if (edit.key === "tool-fix") {
          const fix = toolFixFor(store.current(), ctx.model);
          return `Saved ${describeEdit(edit)}. Current model: ${fix.enabled ? "On" : "Off"} · ${fix.source}.`;
        }
        return `Saved ${describeEdit(edit)}. Applies on the next request.`;
      };
      try {
        if (args[0] === "set") { report(ctx, save(parseArgs(args.slice(1), ctx.model))); return; }
        if (args.length === 1 && args[0] === "help") { report(ctx, help); return; }
        if (args.length === 1 && args[0] === "status") { report(ctx, status()); return; }
        if (args.length) { throw new Error(help); }
        if (ctx.mode !== "tui") { report(ctx, `The settings panel requires Pi’s terminal. Use /9router-config set or status.\n${status()}`); return; }
        await showConfigPanel(ctx, store.path, snapshot, save);
      } catch (error) { report(ctx, error instanceof Error ? error.message : "Cannot read or save 9router settings", "error"); }
    },
  });
}
