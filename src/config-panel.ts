import { homedir } from "node:os";
import { sep } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, Key, matchesKey, SelectList, wrapTextWithAnsi, type Component, type Focusable, type SelectItem } from "@earendil-works/pi-tui";
import { cleanText, exactSelector, modelName, modelRow, parseSeconds, type ConfigRow, type SettingEdit, type Tri } from "./config-options.ts";
import { bodyRows, frame, layout, overlay, sectionLines } from "./config-frame.ts";
import { isRouterChat, PROVIDER_ID, ROUTER_API, stripProviderPrefix, type SelectedModel } from "./routing.ts";
import { defaults, maxTimeoutSeconds } from "./settings.ts";
import type { SettingsSnapshot } from "./settings-store.ts";

export interface PanelSnapshot extends SettingsSnapshot { rows: ConfigRow[] }
interface Keys { confirm: boolean; nav: boolean }
type Action = "Save" | "Choose";

/** One level of the editor stack. Each kind owns its rendering and input; the panel only frames the top page. */
interface Page {
  readonly hint: string;
  heading(): string;
  /** How many wrapped hint lines fit, given the body capacity. */
  hintRows(capacity: number): number;
  /** Input and list lines, fitted to the rows left after the heading and hint. */
  fields(inner: number, room: number): string[];
  footer(inner: number): string;
  handleInput(data: string, keys: Keys): void;
  setFocused(focused: boolean): void;
  invalidate(): void;
}

/** The saved value as an editor choice. */
function storedChoice(stored: boolean | undefined): Tri {
  if (stored === undefined) { return "default"; }
  return stored ? "on" : "off";
}
function storedDuration(stored: number | null | undefined) {
  if (stored === undefined) { return "default"; }
  return stored === null ? "off" : "custom";
}

const editorHintRows = (capacity: number) => Math.max(0, Math.min(layout.maxEditorHintRows, capacity - layout.editorReservedRows));

/** One overlay throughout: pick a row, search its choices, save or go back one level. */
export async function showConfigPanel(ctx: ExtensionCommandContext, path: string, load: () => PanelSnapshot, save: (edit: SettingEdit) => void): Promise<void> {
  const displayPath = path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path;
  await ctx.ui.custom<void>((tui, theme, keys, done) => {
    let view = load();
    let selected = 0;
    /** The highlighted row. configRows always returns rows; keep the index in range if a reload ever returns fewer. */
    const selectedRow = (): ConfigRow => {
      selected = Math.min(selected, view.rows.length - 1);
      const row = view.rows[selected];
      if (!row) { throw new Error("No settings to show."); }
      return row;
    };
    let focused = false;
    const pages: Page[] = [];
    const defaultNotice = "Changes are saved immediately and apply on the next request.";
    let notice = view.warning ?? defaultNotice;
    let error = !!view.warning;

    function back() {
      pages.pop();
      notice = view.warning ?? defaultNotice;
      error = !!view.warning;
    }
    function commit(change: SettingEdit, label: string) {
      save(change); // On error, keep the editor and the user's input on screen.
      view = load();
      pages.length = 0;
      notice = view.warning ?? `${label} saved. Applies on the next request.`;
      error = !!view.warning;
    }
    function input(placeholder: string) {
      const field = new Input({ placeholder, placeholderStyle: s => theme.fg("dim", s) });
      field.focused = focused;
      return field;
    }

    function listPage(title: string, hint: string, items: SelectItem[], current: string, action: Action, choose: (value: string) => void): Page {
      const field = input("Type to filter…");
      let height: number = layout.maxListRows;
      const listFor = (query: string, keep?: string) => {
        const matches = items.filter(i => i.label.toLowerCase().includes(query.trim().toLowerCase()));
        const list = new SelectList(matches, height, {
          selectedPrefix: s => theme.fg("accent", s), selectedText: s => theme.fg("accent", s), description: s => theme.fg("muted", s),
          scrollInfo: s => theme.fg("dim", s), noMatch: () => theme.fg("warning", "  No matching choices"),
        });
        if (keep !== undefined || !query) { list.setSelectedIndex(Math.max(0, matches.findIndex(i => i.value === (keep ?? current)))); }
        return list;
      };
      let list = listFor("");
      return {
        hint,
        heading: () => action === "Save" ? `Edit ${title}` : title,
        hintRows: editorHintRows,
        fields(inner, room) {
          const next = Math.min(layout.maxListRows, Math.max(1, room));
          if (next !== height) { height = next; list = listFor(field.getValue(), list.getSelectedItem()?.value); }
          return [...field.render(inner), ...list.render(inner)];
        },
        footer: inner => `${inner >= layout.wideFooterWidth ? "Type to filter · ↑↓ Move · " : ""}Enter ${action} · Esc Back`,
        handleInput(data, { confirm, nav }) {
          if (confirm) { const item = list.getSelectedItem(); if (item) { choose(item.value); } }
          else if (nav) { list.handleInput(data); }
          else { field.handleInput(data); list = listFor(field.getValue()); }
        },
        setFocused(v) { field.focused = v; },
        invalidate() { field.invalidate(); list.invalidate(); },
      };
    }

    function textPage(title: string, hint: string, placeholder: string, action: Action, submit: (value: string) => void): Page {
      const field = input(placeholder);
      return {
        hint,
        heading: () => action === "Save" ? `Edit ${title}` : title,
        hintRows: editorHintRows,
        fields: inner => field.render(inner),
        footer: () => `Enter ${action} · Esc Back`,
        handleInput(data, { confirm }) { if (confirm) { submit(field.getValue().trim()); } else { field.handleInput(data); } },
        setFocused(v) { field.focused = v; },
        invalidate() { field.invalidate(); },
      };
    }

    function infoPage(title: string, hint: string): Page {
      return {
        hint,
        heading: () => title,
        hintRows: capacity => Math.max(1, capacity - 1),
        fields: () => [],
        footer: () => "Esc Back",
        handleInput(_data, { confirm }) { if (confirm) { back(); } },
        setFocused() {},
        invalidate() {},
      };
    }

    function pickModel() {
      const known = new Map<string, SelectedModel>();
      for (const m of ctx.modelRegistry.getAll()) { if (isRouterChat(m)) { known.set(m.id, m); } }
      if (isRouterChat(ctx.model)) { known.set(ctx.model.id, ctx.model); }
      const isExact = (id: string) => { try { exactSelector(id); return true; } catch { return false; } };
      const ids = [...new Set([...known.keys(), ...Object.keys(view.settings.toolFix ?? {})])].filter(isExact).sort((a, b) => a.localeCompare(b));
      const select = (id: string) => {
        exactSelector(id);
        edit(modelRow(view.settings, known.get(id) ?? { id, provider: PROVIDER_ID, api: ROUTER_API }), id);
      };
      const items = [{ label: "Enter a model ID or alias…", value: "" }, ...ids.map(id => ({ label: id, value: id,
        description: Object.hasOwn(view.settings.toolFix ?? {}, id) ? "Your rule" : undefined }))];
      pages.push(listPage("Model exceptions", "Choose a 9router model or enter an alias not in the list.", items, "", "Choose", id => {
        if (id) { select(id); }
        else { pages.push(textPage("Model ID or alias", "For example: cx/gpt-5.4 or my-coding-alias.", "Exact model ID or alias", "Choose", s => select(stripProviderPrefix(s)))); }
      }));
    }

    function edit(row: ConfigRow, title = row.label) {
      const e = row.edit;
      if (e.kind === "info") { pages.push(infoPage(title, `${row.value}. ${row.help}`)); return; }
      if (e.kind === "models") { pickModel(); return; }
      if (e.kind === "duration") {
        const options = [{ label: "Set a time limit…", value: "custom" }, { label: "Off · wait without a time limit", value: "off" },
          { label: `Use default · ${defaults.firstContentTimeoutSeconds} seconds`, value: "default" }];
        pages.push(listPage(title, `${row.value}. ${row.help}`, options, storedDuration(e.stored), "Choose", value => {
          if (value === "off" || value === "default") { commit({ key: "first-content-timeout", value }, title); return; }
          pages.push(textPage(title, `Enter 1 to ${maxTimeoutSeconds} whole seconds. Example: 180 waits three minutes.`, "Seconds (e.g. 180)", "Save",
            v => {
              let seconds: number;
              try { seconds = parseSeconds(v); } catch { throw new Error(`Enter 1 to ${maxTimeoutSeconds} whole seconds, for example 180.`); }
              commit({ key: "first-content-timeout", value: seconds }, title);
            }));
        }));
        return;
      }
      const inherit = e.key === "tool-fix" && !e.scope.endsWith("/*") ? "Inherit" : "Use default";
      const options = [{ label: "On", value: "on" }, { label: "Off", value: "off" }, { label: `${inherit} · ${e.inherit}`, value: "default" }];
      pages.push(listPage(title, row.help, options, storedChoice(e.stored), "Save", v => {
        const value = v as Tri;
        commit(e.key === "tool-fix" ? { key: "tool-fix", value, scope: e.scope } : { key: e.key, value }, title);
      }));
    }

    return {
      capturesViewportInput: true,
      get focused() { return focused; },
      set focused(v: boolean) { focused = v; for (const p of pages) { p.setFocused(v); } },
      invalidate() { for (const p of pages) { p.invalidate(); } },
      render(width: number) {
        const page = pages.at(-1), inner = Math.max(1, width - layout.frameColumns), capacity = bodyRows(tui.terminal.rows);
        const wrap = (s: string, max: number) => wrapTextWithAnsi(cleanText(s), inner).slice(0, max).map(line => theme.fg("muted", line));
        const message = theme.fg(error ? "error" : "dim", cleanText(notice));
        let body: string[], footer: string;
        if (page) {
          const hints = wrap(page.hint, page.hintRows(capacity));
          // Leave room for the heading, the input line and an optional scroll indicator.
          const fields = page.fields(inner, capacity - hints.length - layout.editorChromeRows - Number(error));
          body = [theme.fg("accent", theme.bold(cleanText(page.heading()))), ...hints, ...fields];
          if (error) { body = [...body.slice(0, Math.max(0, capacity - 1)), message]; }
          footer = page.footer(inner);
        } else {
          const row = selectedRow();
          const hints = wrap(row.help, Math.min(layout.maxRowHelpRows, Math.max(1, capacity - layout.listReservedRows)));
          const lines = sectionLines(theme, view.rows, selected, inner, Math.max(1, capacity - hints.length - layout.listChromeRows));
          body = [theme.fg("muted", `Current model: ${modelName(ctx.model)}`), ...lines, ...hints, message];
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
          else if (page) { page.handleInput(data, { confirm, nav: up || down || matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown) }); }
          else if (confirm || matchesKey(data, Key.right)) { edit(selectedRow()); }
          else if (up || down) { selected = (selected + (up ? -1 : 1) + view.rows.length) % view.rows.length; }
        } catch (e) { notice = e instanceof Error ? e.message : "Could not save this setting."; error = true; }
        tui.requestRender();
      },
    } satisfies Component & Focusable;
  }, { ...overlay, blocked: { kind: "question", message: "9Router settings" } });
}
