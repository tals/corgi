//! Runtime settings in settings.json beside workspaces.json. People may edit
//! the file by hand; a save keeps the keys it doesn't set.
import { readFileSync } from "node:fs";
import * as os from "./os";
import { Store } from "./workspace";
import * as workspaceActivity from "./workspace_activity";

export function path(socket = os.socketPath()) {
  const state = Store.statePath(socket);
  if (!state.endsWith("workspaces.json")) throw Error("InvalidStatePath");
  return state.slice(0, -"workspaces.json".length) + "settings.json";
}
/** The saved settings, or none when the file is missing, oversized or not an object. */
export function read(file: string): Record<string, unknown> {
  try {
    const data = readFileSync(file);
    if (data.length > 65536) return {};
    const value = JSON.parse(data.toString());
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
export function update(file: string, changes: Record<string, unknown>) {
  os.atomicWrite(file, JSON.stringify({ ...read(file), ...changes }, null, 2), 0o600, false);
}
/** The shell new panes run, as written: an absolute path or a name on PATH. */
/** Whether Corgi probes the ports servers announce, for the sidebar's link
 * button. On unless the file says false. */
export function smartLinks(file = path()): boolean {
  return read(file).smart_links !== false;
}
/** Whether Corgi starts a turn again that failed on an overloaded model. On
 * unless the file says false. */
export function autoRetry(file = path()): boolean {
  return read(file).auto_retry !== false;
}
/** The workspace auto-order switch and thresholds; malformed values take
 * their defaults. */
export function autoOrder(file = path()): workspaceActivity.Settings {
  return workspaceActivity.parse(read(file));
}
export function shell(file = path()): string | null {
  const value = read(file).shell;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
/** Default per-pane scrollback budget (10 MB). */
export const default_scrollback_bytes = 10_000_000;
const scrollback_units: Record<string, number> = {
  "": 1,
  b: 1,
  k: 1_000,
  kb: 1_000,
  kib: 1024,
  m: 1_000_000,
  mb: 1_000_000,
  mib: 1024 ** 2,
  g: 1_000_000_000,
  gb: 1_000_000_000,
  gib: 1024 ** 3,
};
/** Parses a scrollback byte budget: a non-negative integer, human size like
 * `"50mb"` / `"512kb"` / `"1gb"`, or `"unlimited"` (`null`). Returns
 * `undefined` when unset or invalid. */
export function parseScrollbackLimit(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number")
    return Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === "unlimited") return null;
  const match = /^(\d+(?:\.\d+)?)\s*(b|k|kb|kib|m|mb|mib|g|gb|gib)?$/.exec(trimmed);
  if (!match) return undefined;
  const [, amount, unit = ""] = match;
  if (!unit && amount.includes(".")) return undefined;
  const bytes = Math.floor(Number(amount) * scrollback_units[unit]);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
}
/** Per-pane scrollback limit in bytes (`null` for unlimited), defaulting to 10 MB. */
export function scrollbackLimit(file = path()): number | null {
  const parsed = parseScrollbackLimit(read(file).scrollback_limit);
  return parsed === undefined ? default_scrollback_bytes : parsed;
}
