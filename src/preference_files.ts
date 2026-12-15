//! The updater and viewers share the preference files and their locks.
import { join, dirname, basename } from "node:path";
import { tmpdir, userInfo } from "node:os";
import {
  readFileSync,
  existsSync,
  rmSync,
  mkdirSync,
  openSync,
  writeSync,
  fsyncSync,
  closeSync,
  renameSync,
  statSync,
  accessSync,
  fchmodSync,
  constants,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { flock } from "./native_bridge";
import * as os from "./os";
import * as i18n from "./i18n";
import * as state_formats from "./persist/state_formats";
import type { ViewerFiles as Files } from "./persist/revision_values";

type Raw = Record<string, unknown>;
/** viewer.json, which viewers write. */
export function path(env = process.env): string {
  if (env.XDG_STATE_HOME) return join(env.XDG_STATE_HOME, "corgi", "viewer.json");
  if (!env.HOME) throw Error("NoHome");
  return join(env.HOME, ".local", "state", "corgi", "viewer.json");
}
/** config.json, which a person may keep with their dotfiles. A developer
 * environment keeps its own. */
export function configPath(env = process.env): string {
  if (env.CORGI_ENV_DIR) return join(env.CORGI_ENV_DIR, "config", "corgi", "config.json");
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "corgi", "config.json");
  if (!env.HOME) throw Error("NoHome");
  return join(env.HOME, ".config", "corgi", "config.json");
}
export type Paths = { viewer: string; config: string; lock?: string };
export function paths(env = process.env): Paths {
  return { viewer: path(env), config: configPath(env), lock: sharedLockPath(env) };
}
const history = state_formats.viewer,
  /** The revision of a viewer.json that records none, from before it did. */
  unstamped = history.ancestors.at(-1)!;
export function stamp(viewer: Raw): string {
  return typeof viewer.format === "string" ? viewer.format : unstamped;
}
/** Whether this build knows viewer.json's revision; one it doesn't came from a newer build. */
export function known(viewer: Raw): boolean {
  return history.ancestors.includes(stamp(viewer));
}
export function downgrade(input: Files, target: string): Files {
  const output = history.down(input, target) as Files;
  if (target === unstamped) delete output.viewer.format;
  else output.viewer.format = target;
  return output;
}
/** The last release before viewers advertised their readable revisions. */
export const previousViewer = "7f791e9ff70d";
export function hasSidebar(config: Raw | null) {
  return config && ("sidebar_render" in config || "sidebar_sort" in config || "sidebar_sorts" in config);
}
/** Publish the older viewer's own preferences. Write viewer.json first so a
 * failed config write cannot leave the choices missing from both files. */
export function prepareRollback(readable: readonly string[] = [previousViewer], where = paths()): (() => void) | null {
  const target = history.ancestors.find(id => readable.includes(id));
  if (!target || target === history.current || (!existsSync(where.viewer) && !existsSync(where.config))) return null;
  return locked(where, () => {
    let viewer, config;
    try {
      viewer = readRaw(where.viewer);
      config = readRaw(where.config);
    } catch {
      // As on startup, leave an unreadable pair alone.
      return null;
    }
    const disk = { viewer, config };
    const from = stamp(viewer ?? {});
    if (!history.ancestors.includes(from)) return null;
    // A config restored from dotfiles may be the only file present.
    if (!hasSidebar(config) && history.ancestors.indexOf(from) >= history.ancestors.indexOf(target)) return null;
    const output = downgrade({ viewer: viewer ?? {}, config }, target);
    const changes: { key: keyof Files; before: string | null; after: string }[] = [];
    for (const key of ["viewer", "config"] as const) {
      const value = output[key];
      if (value === null || same(value, disk[key])) continue;
      const path = where[key];
      changes.push({
        key,
        before: disk[key] === null ? null : readFileSync(path, "utf8"),
        after: serialize(path, value),
      });
    }
    if (!changes.length) return null;
    const written: typeof changes = [];
    function restore() {
      // Restore config.json before removing the older viewer's sidebar choices.
      for (const { key, before } of written.toReversed()) {
        if (before === null) rmSync(os.linkTarget(where[key]), { force: true });
        else atomicWrite(where[key], before);
      }
    }
    function undo() {
      // A viewer may have saved during startup. Check both files, even if only
      // one needed writing. A new sidebar choice wins over the whole export.
      for (const key of ["viewer", "config"] as const) {
        let current;
        try {
          current = readRaw(where[key]);
        } catch {
          return;
        }
        if (same(current, output[key])) continue;
        if (!current) return;
        const original = disk[key] ?? {},
          exported = output[key] ?? {};
        const fields = new Set(
          key === "viewer" ? ["format", "agents", "agent_sort"] : ["sidebar_render", "sidebar_sort", "sidebar_sorts"],
        );
        for (const field of [...Object.keys(original), ...Object.keys(exported)])
          if (!same(original[field], exported[field])) fields.add(field);
        for (const field of fields) {
          if (!same(current[field], exported[field])) return;
          if (Object.hasOwn(original, field)) current[field] = original[field];
          else delete current[field];
        }
        // Preserve unrelated changes such as a new theme or scroll position.
        const change = written.find(change => change.key === key);
        if (change) change.before = serialize(where[key], current);
      }
      restore();
    }
    try {
      for (const change of changes) {
        atomicWrite(where[change.key], change.after);
        written.push(change);
      }
    } catch (error) {
      restore();
      throw error;
    }
    return () => locked(where, undo);
  });
}
/** The previous release, like this one, reads neither file past 64 KiB, so
 * a long workspace order drops the indentation before it doesn't fit. */
export function serialize(file: string, value: Raw): string {
  for (const text of [JSON.stringify(value, null, 2), JSON.stringify(value)])
    if (Buffer.byteLength(text) <= limit) return text;
  const name = basename(file),
    reason = i18n.t`larger than 64 KiB`;
  throw Error(i18n.t`Can't save ${name} (${reason})`);
}
const limit = 64 * 1024;
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
/** The file's JSON object, or null when there is no file. */
export function readRaw(file: string): Raw | null {
  let text: string;
  try {
    if (statSync(file).size > limit) throw Error(i18n.t`larger than 64 KiB`);
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const d = JSON.parse(text);
  if (!d || typeof d !== "object" || Array.isArray(d)) throw Error(i18n.t`not a JSON object`);
  return d;
}
/** Holds the older viewers' lock, then the shared preferences lock. Atomic
 * replacement changes the files' own inodes, so neither can hold a lock. */
export function locked<T>(where: Paths, body: () => T): T {
  mkdirSync(dirname(where.viewer), { recursive: true });
  const busy = () => Error("Preferences are being saved by another viewer. Try again.");
  // XXX: Remove for next protocol bump. Older viewers only take this lock.
  const state = openSync(`${where.viewer}.lock`, "a", 0o600);
  let shared: number | null = null;
  try {
    if (!flock(state)) throw busy();
    const lockFile = where.lock ?? sharedLock();
    if (where.lock) os.privateDirectory(dirname(lockFile));
    shared = openSync(lockFile, "a", 0o600);
    if (!flock(shared)) throw busy();
    return body();
  } finally {
    if (shared !== null) closeSync(shared);
    closeSync(state);
  }
}
function sharedLockPath(env = process.env): string {
  const runtime = env.XDG_RUNTIME_DIR,
    folder = runtime
      ? join(runtime, "corgi", "locks")
      : join(tmpdir(), `corgi-${process.getuid?.() ?? userInfo().uid}`, "locks");
  return join(folder, "preferences.lock");
}
/** One named lock in the user's runtime directory serializes preference saves,
 * including separate configs and paths through linked folders. It stays outside
 * ~/.config, which may be read-only or on NFS. */
export function sharedLock(env = process.env): string {
  const file = sharedLockPath(env);
  os.privateDirectory(dirname(file));
  return file;
}
export function atomicWrite(file: string, text: string): void {
  const path = os.linkTarget(file);
  let mode = 0o600;
  try {
    mode = statSync(path).mode & 0o777;
    accessSync(path, constants.W_OK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // One its owner made read-only, as dotfile managers do, stays as it is.
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      const name = basename(file);
      throw Error(i18n.t`${name} is read-only; Corgi leaves it as it is`);
    }
    if (code !== "ENOENT") throw error;
  }
  mkdirSync(dirname(path), { recursive: true });
  // Every viewer uses these files, so each writer needs its own temporary file.
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", mode);
  try {
    fchmodSync(fd, mode);
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}
