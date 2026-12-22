import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyImpersonation, isImpersonateSetting, styles, type ImpersonateSetting, type PromptOptions } from "./impersonate.ts";
import { preferences } from "./settings.ts";
import type { SettingsStore } from "./settings-store.ts";

const STATUS_KEY = "9router-impersonate";
const usage = `Usage: /impersonate off | ${styles.join(" | ")} | status`;

function describe(mode: ImpersonateSetting) {
  return mode === "off" ? "Off · Pi's own system prompt" : `${mode} · the ${mode} system prompt replaces Pi's`;
}

/** `/impersonate` switches every model between Pi's prompt and a vendor prompt. The choice is saved for all sessions. */
export function registerImpersonation(pi: ExtensionAPI, store: SettingsStore) {
  const mode = () => preferences(store.current()).impersonate;
  const showStatus = (ctx: ExtensionContext) => {
    const current = mode();
    ctx.ui.setStatus(STATUS_KEY, current === "off" ? undefined : `impersonating ${current}`);
  };
  let warnedCustom = false;

  pi.registerCommand("impersonate", {
    description: `Replace Pi's system prompt with the Codex, Claude Code or Antigravity prompt (${["off", ...styles].join(" | ")} | status)`,
    getArgumentCompletions(prefix) {
      const hits = ["off", ...styles, "status"].filter(v => v.startsWith(prefix)).map(value => ({ value, label: value }));
      return hits.length ? hits : null;
    },
    async handler(input, ctx) {
      const report = (text: string, error = false) => {
        if (ctx.hasUI) { ctx.ui.notify(text, error ? "error" : "info"); }
        else { process.stderr.write(`${text}\n`); }
      };
      const arg = input.trim();
      try {
        if (!arg || arg === "status") { report(`Impersonation: ${describe(mode())}\n${usage}`); return; }
        if (!isImpersonateSetting(arg)) { throw new Error(usage); }
        store.update(s => { if (arg === "off") { delete s.impersonate; } else { s.impersonate = arg; } });
        warnedCustom = false;
        showStatus(ctx);
        report(`Impersonation: ${describe(arg)}. Applies from your next message.`);
      } catch (error) { report(error instanceof Error ? error.message : "Cannot save the impersonation setting", true); }
    },
  });

  pi.on("session_start", (_event, ctx) => showStatus(ctx));

  pi.on("before_agent_start", (event, ctx) => {
    const current = mode();
    if (current === "off") { return; }
    const result = applyImpersonation(current, event.systemPromptOptions as PromptOptions, ctx.model);
    if (result === "custom-prompt" && !warnedCustom) {
      warnedCustom = true;
      ctx.ui.notify(`Impersonation (${current}) skipped: a custom system prompt is set, and it is never replaced.`, "warning");
    }
  });
}
