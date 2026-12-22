import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { validateSettings, type RouterSettings } from "./settings.ts";

const maxBytes = 64 * 1024;
const maxLabel = `${maxBytes / 1024} KiB`;
const hasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;

/** Clean up after a failed step, leading with why it failed; a leftover file is secondary. */
function failAfter(error: unknown, cleanup: () => void, leftover: string): never {
  try { cleanup(); } catch (cleanupError) {
    const reason = error instanceof Error ? error.message : "Settings save failed";
    throw new AggregateError([error, cleanupError], `${reason} (${leftover})`, { cause: error });
  }
  throw error;
}

/** A lock already removed by hand must not turn a successful save into a failure. */
function removeLock(lock: string): void {
  try { unlinkSync(lock); } catch (error) { if (!hasCode(error, "ENOENT")) { throw error; } }
}

/** Settings plus why they may be stale: the warning travels with the value it describes. */
export interface SettingsSnapshot { settings: RouterSettings; warning?: string }

/** What commands and request hooks need from the settings file; lets tests substitute an in-memory store. */
export interface SettingsSource {
  readonly path: string;
  /** Re-read the file. On failure, keep the last valid settings and say why. */
  load(): SettingsSnapshot;
  /** `load().settings`, for request paths that never show the warning. */
  current(): RouterSettings;
  update(change: (settings: RouterSettings) => void): void;
}

/** Reads never create a file. Each request sees edits from other Pi sessions; no I/O per token. */
export class SettingsStore implements SettingsSource {
  readonly path: string;
  private lastGood: RouterSettings = {};
  /** Identity of the file `lastGood` was parsed from. Writers replace the file by rename, which changes it. */
  private stamp?: string;

  constructor(path: string) { this.path = path; }

  /** `reuse` skips parsing and validation when the file is the one `lastGood` came from. */
  private read(reuse: boolean): { settings: RouterSettings; stamp?: string } {
    let fd: number;
    try { fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (hasCode(error, "ENOENT")) { return { settings: {} }; } throw error; }
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.size > maxBytes) { throw new Error(`Expected a regular settings file of at most ${maxLabel}.`); }
      const stamp = `${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`;
      if (reuse && stamp === this.stamp) { return { settings: this.lastGood, stamp }; }
      const raw = readFileSync(fd, "utf8");
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { throw new Error("Invalid JSON."); }
      return { settings: validateSettings(parsed), stamp };
    } finally { closeSync(fd); }
  }

  /** A malformed file should neither break the provider nor be overwritten by a quick command. */
  load(): SettingsSnapshot {
    try {
      const { settings, stamp } = this.read(true);
      this.lastGood = settings;
      this.stamp = stamp;
      return { settings };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : "read failed").replace(/\.$/, "");
      return { settings: this.lastGood, warning: `Cannot read ${this.path}: ${reason}. Using last valid settings or defaults.` };
    }
  }

  current(): RouterSettings {
    return this.load().settings;
  }

  /** Re-read under an exclusive writer lock, change only the requested field, then replace atomically. */
  update(change: (settings: RouterSettings) => void): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const lock = `${this.path}.lock`;
    let fd: number;
    // A leftover lock is never taken over automatically: two writers could both judge it stale and then race.
    // The error names the file instead, so a person can remove it once no writer is running.
    try { fd = openSync(lock, "wx", 0o600); }
    catch (error) {
      if (hasCode(error, "EEXIST")) { throw new Error(`Settings are being edited. Retry; if no writer is running, remove the stale lock: ${lock}`); }
      throw error;
    }
    const release = () => { try { closeSync(fd); } finally { removeLock(lock); } };
    try { this.save(change); }
    catch (error) { failAfter(error, release, `lock left behind: ${lock}`); }
    release();
  }

  /** The locked part of `update`. */
  private save(change: (settings: RouterSettings) => void): void {
    // Never reuse the cached object here: `change` mutates it, and a failed validation must leave lastGood intact.
    const next = this.read(false).settings;
    change(next);
    validateSettings(next);
    const json = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(json) > maxBytes) { throw new Error(`Settings would exceed ${maxLabel}.`); }
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    const out = openSync(tmp, "wx", 0o600);
    try {
      try { writeFileSync(out, json); } finally { closeSync(out); }
      renameSync(tmp, this.path);
    } catch (error) { failAfter(error, () => unlinkSync(tmp), `temporary file left behind: ${tmp}`); }
    this.lastGood = next;
    this.stamp = undefined; // the next load re-stats the renamed file
  }
}
