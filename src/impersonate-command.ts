import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { completions, report } from "./command-helpers.ts";
import { describeImpersonation } from "./config-options.ts";
import { applyImpersonation } from "./impersonate.ts";
import { isImpersonateSetting, preferences, styles } from "./settings.ts";
import type { SettingsSource } from "./settings-store.ts";

const STATUS_KEY = "9router-impersonate";
const usage = `Usage: /impersonate off | ${styles.join(" | ")} | status`;

/** `/impersonate` switches every model between Pi's prompt and a vendor prompt. The choice is saved for all sessions. */
export function registerImpersonation(pi: ExtensionAPI, store: Pick<SettingsSource, "current" | "update">): void {
  const mode = () => preferences(store.current()).impersonate;
  const showStatus = (ctx: ExtensionContext) => {
    const current = mode();
    ctx.ui.setStatus(STATUS_KEY, current === "off" ? undefined : `impersonating ${current}`);
  };
  // Warn once per choice, not on every turn; a new /impersonate choice re-arms both warnings.
  let warnedCustom = false, warnedFailure = false;

  pi.registerCommand("impersonate", {
    description: `Replace Pi's system prompt with the Codex, Claude Code or Antigravity prompt (${["off", ...styles].join(" | ")} | status)`,
    getArgumentCompletions: prefix => completions(["off", ...styles, "status"], prefix),
    async handler(input, ctx) {
      const arg = input.trim();
      try {
        if (!arg || arg === "status") { report(ctx, `Impersonation: ${describeImpersonation(mode())}\n${usage}`); return; }
        if (!isImpersonateSetting(arg)) { throw new Error(usage); }
        store.update(s => { if (arg === "off") { delete s.impersonate; } else { s.impersonate = arg; } });
        warnedCustom = warnedFailure = false;
        showStatus(ctx);
        report(ctx, `Impersonation: ${describeImpersonation(arg)}. Applies from your next message.`);
      } catch (error) { report(ctx, error instanceof Error ? error.message : "Cannot save the impersonation setting", "error"); }
    },
  });

  pi.on("session_start", (_event, ctx) => showStatus(ctx));

  pi.on("before_agent_start", (event, ctx) => {
    const current = mode();
    if (current === "off") { return; }
    let result: ReturnType<typeof applyImpersonation>;
    try { result = applyImpersonation(current, event.systemPromptOptions, ctx.model); }
    catch (error) {
      // Leave Pi's prompt in place; a broken template must never block the turn.
      if (!warnedFailure) { warnedFailure = true; report(ctx, `Impersonation (${current}) skipped: ${error instanceof Error ? error.message : String(error)}. Using Pi's prompt.`, "warning"); }
      return;
    }
    if (result === "custom-prompt" && !warnedCustom) {
      warnedCustom = true;
      report(ctx, `Impersonation (${current}) skipped: a custom system prompt is set, and it is never replaced.`, "warning");
    } else if (result === "unsupported" && !warnedFailure) {
      warnedFailure = true;
      report(ctx, `Impersonation (${current}) skipped: this Pi version's prompt options are not recognized. Using Pi's prompt.`, "warning");
    }
  });
}
