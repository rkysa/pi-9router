import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { validateSettings, type RouterSettings } from "./settings.ts";

const maxBytes = 64 * 1024;
const hasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;

/** Reads never create a file. Each request sees edits from other Pi sessions; no I/O per token. */
export class SettingsStore {
  readonly path: string;
  private lastGood: RouterSettings = {};
  warning?: string;

  constructor(path: string) { this.path = path; }

  private read(): RouterSettings {
    let fd: number;
    try { fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (hasCode(error, "ENOENT")) { return {}; } throw error; }
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.size > maxBytes) { throw new Error("Expected a regular settings file of at most 64 KiB."); }
      const raw = readFileSync(fd, "utf8");
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { throw new Error("Invalid JSON."); }
      return validateSettings(parsed);
    } finally { closeSync(fd); }
  }

  /** A malformed file should neither break the provider nor be overwritten by a quick command. */
  current(): RouterSettings {
    try { this.lastGood = this.read(); this.warning = undefined; }
    catch (error) { this.warning = `Cannot read ${this.path}: ${error instanceof Error ? error.message : "read failed"}. Using last valid settings or defaults.`; }
    return this.lastGood;
  }

  /** Re-read under an exclusive writer lock, change only the requested field, then replace atomically. */
  update(change: (settings: RouterSettings) => void): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const lock = `${this.path}.lock`;
    let fd: number;
    try { fd = openSync(lock, "wx", 0o600); }
    catch (error) {
      if (hasCode(error, "EEXIST")) { throw new Error(`Settings are being edited. Retry; if no writer is running, remove the stale lock: ${lock}`); }
      throw error;
    }
    try {
      const next = this.read();
      change(next);
      validateSettings(next);
      const json = JSON.stringify(next, null, 2) + "\n";
      if (Buffer.byteLength(json) > maxBytes) { throw new Error("Settings would exceed 64 KiB."); }
      const tmp = `${this.path}.${randomUUID()}.tmp`;
      const out = openSync(tmp, "wx", 0o600);
      try {
        try { writeFileSync(out, json); } finally { closeSync(out); }
        renameSync(tmp, this.path);
      } catch (error) {
        try {
          unlinkSync(tmp);
        } catch (cleanupError) {
          // Lead with why the save failed; the leftover temporary file is secondary.
          const reason = error instanceof Error ? error.message : "Settings save failed";
          throw new AggregateError([error, cleanupError], `${reason} (temporary file left behind: ${tmp})`, { cause: error });
        }
        throw error;
      }
      this.lastGood = next;
      this.warning = undefined;
    } finally { try { closeSync(fd); } finally { unlinkSync(lock); } }
  }
}
