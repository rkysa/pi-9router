import { basename } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { cleanText, type ConfigRow } from "./config-options.ts";

// Follow /factorio-config's geometry, framing and keyboard colors without requiring that extension.
export const overlay = { overlay: true, overlayOptions: { anchor: "center", width: "84%", maxHeight: "80%", margin: 1 } } as const;
export const bodyRows = (rows: number) => Math.max(1, Math.min(24, Math.floor(rows * 0.8) - 4));

export function frame(theme: Theme, width: number, path: string, body: string[], keys: string) {
  const title = "9Router settings";
  if (width < 4) { return [title, ...body, keys].map(line => truncateToWidth(line, Math.max(0, width))); }
  const edge = (s: string) => theme.fg("borderMuted", s);
  const content = (s: string) => edge("│") + theme.bg("toolPendingBg", ` ${truncateToWidth(s, width - 4, "…", true)} `) + edge("│");
  const name = truncateToWidth(title, Math.max(0, width - 7));
  const top = name ? edge("╭─ ") + theme.fg("accent", theme.bold(name)) + edge(` ${"─".repeat(width - 5 - visibleWidth(name))}╮`) : edge(`╭${"─".repeat(width - 2)}╮`);
  const footer = keys.split(" · ").map(part => { const i = part.indexOf(" "); return i < 0 ? theme.fg("muted", part) : theme.fg("accent", part.slice(0, i)) + theme.fg("muted", part.slice(i)); }).join(theme.fg("dim", " · "));
  const file = cleanText(path), short = `…/${basename(file)}`;
  // Keep the filename visible even when a long agent directory won't fit. Status shows the full path.
  const context = [`User settings · ${file}`, `User settings · ${short}`, `User · ${short}`, basename(file)];
  return [top, content(theme.fg("muted", context.find(s => visibleWidth(s) <= width - 4) ?? basename(file))), ...body.map(content), content(footer), edge(`╰${"─".repeat(width - 2)}╯`)];
}

export function sectionLines(theme: Theme, rows: ConfigRow[], selected: number, width: number, capacity: number) {
  const items: string[] = [];
  const labelWidth = Math.min(22, Math.max(1, Math.floor(width * 0.48)));
  let position = 0;
  rows.forEach((row, index) => {
    if (row.section !== rows[index - 1]?.section) {
      if (index && capacity >= 6) { items.push(""); }
      items.push(theme.bold(row.section));
    }
    const active = index === selected;
    if (active) { position = items.length; }
    const line = `${active ? "› " : "  "}${truncateToWidth(row.label, labelWidth, "…", true)}  ${cleanText(row.value)}`;
    items.push(active ? theme.fg("accent", line) : line);
  });
  const start = Math.max(0, Math.min(position - Math.floor(capacity / 2), items.length - capacity));
  return items.slice(start, start + capacity);
}
