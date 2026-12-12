//! A file a pane's text names: a path the native layer found in plain text
//! (`Link.path`), or a file:// link, with the line and column the text gave.
//! The viewer checks that it names a file on the pane's machine before it
//! underlines it, peeks at it or opens it.
import { homedir, hostname } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type * as fileAccess from "./file_access";

export interface Ref {
  path: string;
  /** 1-based, as the text gave them. */
  line: number | null;
  /** Last 1-based line of a range, when past `line`. */
  end_line: number | null;
  column: number | null;
}
/** A line or column the text gave; null for none, or for 0, which none is. */
const count = (digits: string | undefined) => {
  const n = Number(digits ?? 0);
  return n >= 1 && Number.isSafeInteger(n) ? n : null;
};
const endLine = (line: number | null, digits: string | undefined) => {
  const end = count(digits);
  return line !== null && end !== null && end > line ? end : null;
};
/** A `:line`, `:line-end`, `:line:col`, `:line:col-end` or `:line:col-end:col` suffix. */
const colon_suffix = /:(\d+)(?::(\d+)(?:-(?:(\d+):\d+|L(\d+)|\d+))?|-L?(\d+)(?::\d+)?)?$/i;
/** A `#L12`, `#12`, `#L12-L20`, `#L12-20`, `#L12C3-L20C8` or `#L12:3-20:8` fragment. */
const hash_fragment =
  /^#L?(\d+)(?:(?::|C)(\d+)(?:-(?:L(\d+)(?:(?::|C)\d+)?|(\d+)(?::|C)\d+|C?\d+))?|-L?(\d+)(?:(?::|C)\d+)?)?$/i;

function fromColon(text: string, allow_colon_in_path: boolean): Ref | null {
  const m = colon_suffix.exec(text);
  const path = m ? text.slice(0, m.index) : text;
  if (!path || (!allow_colon_in_path && path.includes(":"))) return null;
  if (!m) return { path, line: null, end_line: null, column: null };
  const line = count(m[1]);
  return {
    path,
    line,
    end_line: endLine(line, m[3] ?? m[4] ?? m[5]),
    column: line !== null ? count(m[2]) : null,
  };
}
/** The file `uri` names: a found path's text, which is the path then
 * `:line`, `:line-end` or `:line:column`, or a file:// link to `host`, or
 * to any host when `host` is null, as on a computer whose name isn't known. */
export function parse(uri: string, path: boolean, host: string | null = hostname().toLowerCase()): Ref | null {
  if (path) return fromColon(uri, false);
  if (!/^file:\/\//i.test(uri)) return null;
  let url: URL, name: string;
  try {
    url = new URL(uri);
    name = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  // URLs lowercase their host; macOS names often aren't.
  const named = url.hostname;
  if (host !== null && named !== "" && named !== "localhost" && named !== host) return null;
  if (!name || /[\x00-\x1f\x7f]/.test(name)) return null;
  // Tools put the line or range after the path or in the fragment, as `#L12` or `#L12-L20`.
  const fragment = hash_fragment.exec(url.hash);
  if (fragment) {
    const line = count(fragment[1]);
    return {
      path: name,
      line,
      end_line: endLine(line, fragment[3] ?? fragment[4] ?? fragment[5]),
      column: line !== null ? count(fragment[2]) : null,
    };
  }
  return fromColon(name, true);
}
/** Where `path` leads from `cwd`, with `~` as the home folder. */
export function absolute(path: string, cwd: string, home = homedir()): string {
  if (path === "~" || path.startsWith("~/")) return resolve(home, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(cwd || home, path);
}
/** Where to look for `path`: as written, then without a diff's `a/` or `b/`. */
export function candidates(path: string, cwd: string, home = homedir()): string[] {
  const out = [absolute(path, cwd, home)];
  if (/^[ab]\//.test(path)) out.push(absolute(path.slice(2), cwd, home));
  return out;
}

export type Status =
  { kind: "pending" } | { kind: "missing" } | { kind: "file"; path: string; size: number; binary: boolean };
interface Entry {
  status: Status;
  /** Full lookup result (and any prefetched bytes) until a peek consumes it once. */
  found?: fileAccess.Found;
  /** In-flight lookup promise while checking; claimed once so opening a peek shares the same RPC. */
  pending?: Promise<fileAccess.Found | null>;
  at: number;
  checking: boolean;
}
/** How long an answer holds before the next ask checks again. */
export const fresh_ms = 3000;
const max_entries = 512;
const max_prefetched = 8;
/** Whether the names in a machine's panes are its files, checked in the
 * background and remembered a while; `wake` redraws once an answer changes. */
export class Resolver {
  private entries = new Map<string, Entry>();
  private prefetched: Entry[] = [];
  /** The checks in flight, for tests to wait on. */
  checks = new Set<Promise<void>>();
  constructor(
    private wake: () => void,
    private files: fileAccess.Files,
    /** Whether `path` should use `files.peek` (1-RTT `file.read`) rather than metadata-only `find` (`file.stat`). */
    private shouldPeek?: (path: string) => boolean,
  ) {}
  get(ref: Ref, cwd: string, now?: number): Status {
    const live = now === undefined,
      at = now ?? Date.now();
    const key = `${cwd}\0${ref.path}`;
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= max_entries) {
        const oldest = this.entries.keys().next().value!;
        const dropped = this.entries.get(oldest);
        this.entries.delete(oldest);
        if (dropped) this.untrack(dropped);
      }
      entry = { status: { kind: "pending" }, at, checking: false };
      this.entries.set(key, entry);
    }
    if (!entry.checking && (entry.status.kind === "pending" || at - entry.at >= fresh_ms)) {
      entry.checking = true;
      entry.at = at;
      entry.found = undefined;
      this.untrack(entry);
      const lookup =
        this.files.peek && this.shouldPeek?.(ref.path)
          ? this.files.peek(ref.path, cwd)
          : this.files.find(ref.path, cwd);
      const pending = lookup.catch(() => null);
      entry.pending = pending;
      const check = this.check(key, entry, pending, live);
      this.checks.add(check);
      void check.finally(() => this.checks.delete(check));
    }
    return entry.status;
  }
  /** Takes the last lookup result, or the in-flight lookup promise, once for opening a peek. */
  take(ref: Ref, cwd: string, now = Date.now()): fileAccess.Found | Promise<fileAccess.Found | null> | undefined {
    const entry = this.entries.get(`${cwd}\0${ref.path}`);
    if (!entry) return undefined;
    if (entry.checking) {
      const pending = entry.pending;
      entry.pending = undefined;
      return pending;
    }
    if (!entry.found) return undefined;
    const found = entry.found;
    entry.found = undefined;
    this.untrack(entry);
    if (now - entry.at >= fresh_ms) return undefined;
    return found;
  }
  private untrack(entry: Entry): void {
    const i = this.prefetched.indexOf(entry);
    if (i >= 0) this.prefetched.splice(i, 1);
  }
  private async check(
    key: string,
    entry: Entry,
    pending: Promise<fileAccess.Found | null>,
    live: boolean,
  ): Promise<void> {
    const info = await pending;
    entry.checking = false;
    const claimed = entry.pending !== pending;
    if (!claimed) entry.pending = undefined;
    if (this.entries.get(key) !== entry) return;
    if (live) entry.at = Date.now();
    const found: Status = info
      ? { kind: "file", path: info.path, size: info.size, binary: info.binary }
      : { kind: "missing" };
    entry.found = !claimed && info ? info : undefined;
    this.untrack(entry);
    if (entry.found?.head) {
      this.prefetched.push(entry);
      while (this.prefetched.length > max_prefetched) {
        const old = this.prefetched.shift();
        if (old?.found) old.found = { ...old.found, head: undefined };
      }
    }
    const before = entry.status;
    entry.status = found;
    if (
      before.kind !== found.kind ||
      (before.kind === "file" &&
        found.kind === "file" &&
        (before.path !== found.path || before.binary !== found.binary))
    )
      this.wake();
  }
}
