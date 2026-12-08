import { getAgentDir, SettingsManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { configRows, configStatus, help, parseEdit, type RowId } from "./config-options.ts";
import { editRow, pickRow } from "./config-panel.ts";
import type { SettingsStore } from "./settings-store.ts";
import { toolFixFor } from "./settings.ts";

function retryLabel(ctx: ExtensionCommandContext) {
  // Read Pi's own merged disk settings, respecting project trust. Do not implement another retry loop.
  const piSettings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });
  if (piSettings.drainErrors().length) return "Follow Pi (could not read its retry settings)";
  const policy = piSettings.getRetrySettings();
  return policy.enabled ? `Follow Pi · up to ${policy.maxRetries} ${policy.maxRetries === 1 ? "retry" : "retries"}` : "Follow Pi · retries disabled";
}

export function registerConfig(pi: ExtensionAPI, store: SettingsStore, nativeCatalog: () => boolean) {
  pi.registerCommand("9router-config", {
    description: "Configure 9router model compatibility, response guards and web fallback (status | set | help)",
    getArgumentCompletions(prefix) {
      const choices = ["status", "help", "set tool-fix on cx/*", "set tool-fix on openai/*", "set tool-fix off current", "set tool-fix default current",
        "set first-content-timeout 180s", "set first-content-timeout off", "set antigravity-prompt off", "set repetition-guard off", "set web-fallback off"];
      const hits = choices.filter(s => s.startsWith(prefix)).map(value => ({ value, label: value }));
      return hits.length ? hits : null;
    },
    async handler(input, ctx) {
      const report = (text: string, error = false) => {
        if (ctx.hasUI) ctx.ui.notify(text, error ? "error" : "info");
        else process.stderr.write(`${text}\n`); // Keep JSON stdout and the model’s transcript untouched.
      };
      const args = input.trim() ? input.trim().split(/\s+/) : [];
      const rows = () => configRows(store.current(), ctx.model, retryLabel(ctx), nativeCatalog());
      const save = (tokens: string[]) => {
        const edit = parseEdit(tokens, ctx.model);
        store.update(edit.apply);
        if (tokens[0] === "tool-fix") {
          const fix = toolFixFor(store.current(), ctx.model);
          return `Saved ${edit.describe}. Current model: ${fix.enabled ? "On" : "Off"} · ${fix.source}.`;
        }
        return `Saved ${edit.describe}. Applies on the next request.`;
      };
      try {
        if (args[0] === "set") { report(save(args.slice(1))); return; }
        if (args.length === 1 && args[0] === "help") { report(help); return; }
        if (args.length === 1 && args[0] === "status") { report(configStatus(rows(), ctx.model, store.path, store.warning)); return; }
        if (args.length) throw new Error(help);
        if (ctx.mode !== "tui") { report(`The settings panel requires Pi’s terminal. Use /9router-config set or status.\n${configStatus(rows(), ctx.model, store.path, store.warning)}`); return; }
        let last: RowId = "tool-fix", notice = "Changes are saved immediately.";
        for (;;) {
          const options = rows();
          const id = await pickRow(ctx, options, last, store.warning ?? notice);
          if (!id) return;
          last = id;
          try {
            const tokens = await editRow(ctx, options.find(r => r.id === id)!, store.current());
            if (tokens) notice = save(tokens);
          } catch (error) { notice = error instanceof Error ? error.message : "Cannot save settings"; report(notice, true); }
        }
      } catch (error) { report(error instanceof Error ? error.message : "Cannot read or save 9router settings", true); }
    },
  });
}
