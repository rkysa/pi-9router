import { homedir } from "node:os";
import { sep } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, Key, matchesKey, SelectList, wrapTextWithAnsi, type Component, type Focusable, type SelectItem } from "@earendil-works/pi-tui";
import { cleanText, modelName, modelRow, type ConfigRow } from "./config-options.ts";
import { bodyRows, frame, overlay, sectionLines } from "./config-frame.ts";
import { defaults, isRouterChat, maxTimeoutSeconds, validSelector, type RouterSettings, type SelectedModel } from "./settings.ts";

interface Snapshot { settings: RouterSettings; rows: ConfigRow[]; warning?: string }
type Page = { title: string; hint: string } & (
  | { kind: "list"; input: Input; list: SelectList; filter(): void; fit(rows: number): void; choose(value: string): void; action: "Save" | "Choose" }
  | { kind: "text"; input: Input; submit(value: string): void; action: "Save" | "Choose" }
  | { kind: "info" });

/** One overlay throughout: pick a row, search its choices, save or go back one level. */
export async function showConfigPanel(ctx: ExtensionCommandContext, path: string, load: () => Snapshot, save: (tokens: string[]) => void) {
  const displayPath = path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path;
  await ctx.ui.custom<void>((tui, theme, keys, done) => {
    let view = load(), selected = 0, focused = false;
    const pages: Page[] = [];
    const defaultNotice = "Changes are saved immediately and apply on the next request.";
    let notice = view.warning ?? defaultNotice, error = !!view.warning;
    function back() { pages.pop(); notice = view.warning ?? defaultNotice; error = !!view.warning; }
    function commit(tokens: string[], label: string) {
      save(tokens); // On error, keep the editor and the user's input on screen.
      view = load(); pages.length = 0; notice = view.warning ?? `${label} saved. Applies on the next request.`; error = !!view.warning;
    }
    function input(placeholder: string) {
      const field = new Input({ placeholder, placeholderStyle: s => theme.fg("dim", s) }); field.focused = focused; return field;
    }
    function choices(title: string, hint: string, items: SelectItem[], current: string, action: "Save" | "Choose", choose: (value: string) => void) {
      const field = input("Type to filter…");
      let height = 8;
      const listFor = (query: string, selected?: string) => {
        const matches = items.filter(i => i.label.toLowerCase().includes(query.trim().toLowerCase()));
        const list = new SelectList(matches, height, {
          selectedPrefix: s => theme.fg("accent", s), selectedText: s => theme.fg("accent", s), description: s => theme.fg("muted", s),
          scrollInfo: s => theme.fg("dim", s), noMatch: () => theme.fg("warning", "  No matching choices"),
        });
        if (selected !== undefined || !query) { list.setSelectedIndex(Math.max(0, matches.findIndex(i => i.value === (selected ?? current)))); }
        return list;
      };
      const page: Extract<Page, { kind: "list" }> = { title, hint, kind: "list", input: field, list: listFor(""), choose, action,
        filter() { page.list = listFor(field.getValue()); },
        fit(rows) {
          const next = Math.min(8, Math.max(1, rows));
          if (next !== height) { height = next; page.list = listFor(field.getValue(), page.list.getSelectedItem()?.value); }
        },
      };
      pages.push(page);
    }
    function text(title: string, hint: string, placeholder: string, action: "Save" | "Choose", submit: (value: string) => void) {
      pages.push({ kind: "text", title, hint, input: input(placeholder), submit, action });
    }
    function pickModel() {
      const known = new Map<string, SelectedModel>();
      for (const m of ctx.modelRegistry.getAll()) { if (isRouterChat(m)) { known.set(m.id, m); } }
      if (isRouterChat(ctx.model)) { known.set(ctx.model.id, ctx.model); }
      const ids = [...new Set([...known.keys(), ...Object.keys(view.settings.toolFix ?? {})])].filter(id => validSelector(id) && !id.includes("*")).sort((a, b) => a.localeCompare(b));
      const select = (id: string) => {
        if (!validSelector(id) || id.includes("*")) { throw new Error("Enter one exact model ID or alias, not a route pattern."); }
        const m = known.get(id) ?? { id, provider: "9router", api: "openai-completions" };
        edit(modelRow(view.settings, m), id);
      };
      choices("Model exceptions", "Choose a 9router model or enter an alias not in the list.",
        [{ label: "Enter a model ID or alias…", value: "" }, ...ids.map(id => ({ label: id, value: id,
          description: Object.hasOwn(view.settings.toolFix ?? {}, id) ? "Your rule" : undefined }))], "", "Choose", id => {
          if (id) { select(id); } else { text("Model ID or alias", "For example: cx/gpt-5.4 or my-coding-alias.", "Exact model ID or alias", "Choose", s => select(s.replace(/^9router\//, ""))); }
        });
    }
    function edit(row: ConfigRow, title = row.label) {
      const e = row.edit;
      if (e.kind === "info") { pages.push({ kind: "info", title, hint: `${row.value}. ${row.help}` }); return; }
      if (e.kind === "models") { pickModel(); return; }
      if (e.kind === "duration") {
        const options = [{ label: "Set a time limit…", value: "custom" }, { label: "Off · wait without a time limit", value: "off" },
          { label: `Use default · ${defaults.firstContentTimeoutSeconds} seconds`, value: "default" }];
        choices(title, `${row.value}. ${row.help}`, options, e.stored === undefined ? "default" : e.stored === null ? "off" : "custom", "Choose", value => {
          if (value === "custom") {
            text(title, `Enter 1 to ${maxTimeoutSeconds} whole seconds. Example: 180 waits three minutes.`, "Seconds (e.g. 180)", "Save", v => {
              if (!/^\d+s?$/.test(v)) { throw new Error(`Enter 1 to ${maxTimeoutSeconds} whole seconds, for example 180.`); }
              commit(["first-content-timeout", v], title);
            });
          } else { commit(["first-content-timeout", value], title); }
        });
        return;
      }
      const inherit = e.key === "tool-fix" && !e.scope?.endsWith("/*") ? "Inherit" : "Use default";
      choices(title, row.help, [{ label: "On", value: "on" }, { label: "Off", value: "off" }, { label: `${inherit} · ${e.inherit}`, value: "default" }],
        e.stored === undefined ? "default" : e.stored ? "on" : "off", "Save", v => commit([e.key, v, ...(e.scope ? [`9router/${e.scope}`] : [])], title));
    }
    return {
      capturesViewportInput: true,
      get focused() { return focused; }, set focused(v: boolean) { focused = v; for (const p of pages) { if (p.kind !== "info") { p.input.focused = v; } } },
      invalidate() { for (const p of pages) { if (p.kind !== "info") { p.input.invalidate(); } if (p.kind === "list") { p.list.invalidate(); } } },
      render(width: number) {
        const page = pages.at(-1), inner = Math.max(1, width - 4), capacity = bodyRows(tui.terminal.rows), row = view.rows[selected];
        const wrap = (s: string, max: number) => wrapTextWithAnsi(cleanText(s), inner).slice(0, max).map(line => theme.fg("muted", line));
        const context = theme.fg("muted", `Current model: ${modelName(ctx.model)}`);
        const message = theme.fg(error ? "error" : "dim", cleanText(notice));
        let body: string[], footer: string;
        if (page) {
          const heading = theme.fg("accent", theme.bold(cleanText(page.kind !== "info" && page.action === "Save" ? `Edit ${page.title}` : page.title)));
          const hints = wrap(page.hint, page.kind === "info" ? Math.max(1, capacity - 1) : Math.max(0, Math.min(4, capacity - 5)));
          if (page.kind === "list") { page.fit(capacity - hints.length - 3 - Number(error)); } // heading, input and optional scroll indicator
          const fields = page.kind === "info" ? [] : [...page.input.render(inner), ...(page.kind === "list" ? page.list.render(inner) : [])];
          body = [heading, ...hints, ...fields];
          if (error) { body = [...body.slice(0, Math.max(0, capacity - 1)), message]; }
          footer = page.kind === "info" ? "Esc Back" : `${page.kind === "list" && inner >= 48 ? "Type to filter · ↑↓ Move · " : ""}Enter ${page.action} · Esc Back`;
        } else {
          const hints = wrap(row.help, Math.min(3, Math.max(1, capacity - 4)));
          const lines = sectionLines(theme, view.rows, selected, inner, Math.max(1, capacity - hints.length - 2));
          body = [context, ...lines, ...hints, message];
          footer = `↑↓ Move · Enter ${row.edit.kind === "info" ? "Details" : "Edit"} · Esc Close`;
        }
        return frame(theme, width, displayPath, body.slice(0, capacity), footer);
      },
      handleInput(data: string) {
        const page = pages.at(-1);
        const cancel = keys.matches(data, "tui.select.cancel") || matchesKey(data, Key.escape);
        const confirm = keys.matches(data, "tui.select.confirm") || matchesKey(data, Key.enter);
        const up = keys.matches(data, "tui.select.up"), down = keys.matches(data, "tui.select.down");
        try {
          if (cancel) { if (!page) { done(); return; } back(); }
          else if (!page) {
            if (confirm || matchesKey(data, Key.right)) { edit(view.rows[selected]); }
            else if (up || down) { selected = (selected + (up ? -1 : 1) + view.rows.length) % view.rows.length; }
          } else if (page.kind === "list") {
            if (confirm) { const item = page.list.getSelectedItem(); if (item) { page.choose(item.value); } }
            else if (up || down || matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) { page.list.handleInput(data); }
            else { page.input.handleInput(data); page.filter(); }
          } else if (page.kind === "text") {
            if (confirm) { page.submit(page.input.getValue().trim()); } else { page.input.handleInput(data); }
          } else if (confirm) { back(); }
        } catch (e) { notice = e instanceof Error ? e.message : "Could not save this setting."; error = true; }
        tui.requestRender();
      },
    } satisfies Component & Focusable;
  }, { ...overlay, blocked: { kind: "question", message: "9Router settings" } });
}
