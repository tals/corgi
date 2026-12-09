//! accounts.json is the replaceable inventory. Ownership and local preferences
//! stay in account-state.json, outside documents supplied by external tools.
import { closeSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { flock } from "./native_bridge";
import * as os from "./os";
import * as formats from "./persist/state_formats";
import * as inventory from "./account_inventory";
import { Provider } from "./providers";
import * as options from "./agent_options";
import * as agentName from "./agent_name";

export type State = {
  owners: { provider: Provider; dir: string; created: string }[];
  // A running agent cannot re-register a directory omitted by a later replacement.
  seen: Partial<Record<Provider, string[]>>;
  forgotten: string[];
  removed: { provider: Provider; dir: string; name: string; inventory?: string; definition?: inventory.Definition }[];
  defaults: Partial<Record<Provider, string>>;
  launch: { provider: Provider; account: string; options: options.Options }[];
};
export type Files = { inventory: inventory.Document; state: State };
type Snapshot = Files & { rows: inventory.Account[] };
const empty = (): Files => ({
  inventory: { accounts: {} },
  state: { owners: [], seen: {}, forgotten: [], removed: [], defaults: {}, launch: [] },
});
export const seen = (state: State, provider: Provider, dir: string) => state.seen[provider]?.includes(dir) === true;
function track(state: State, rows: inventory.Account[]) {
  let changed = false;
  for (const { provider, dir } of rows) {
    if (!dir || seen(state, provider, dir)) continue;
    (state.seen[provider] ??= []).push(dir);
    changed = true;
  }
  return changed;
}
function privateState(raw: Partial<State> | null): State {
  const state = empty().state;
  if (Array.isArray(raw?.forgotten)) state.forgotten = raw.forgotten.filter(d => typeof d === "string");
  const dir = (value: unknown) => typeof value === "string" && isAbsolute(value);
  if (Array.isArray(raw?.owners))
    state.owners = raw.owners.filter(a => Provider.parse(a?.provider) && dir(a.dir) && typeof a.created === "string");
  if (Array.isArray(raw?.removed))
    state.removed = raw.removed.filter(a => Provider.parse(a?.provider) && dir(a.dir) && agentName.valid(a.name));
  if (Array.isArray(raw?.launch))
    for (const entry of raw.launch) {
      const provider = Provider.parse(entry?.provider),
        clean = options.read(entry?.options);
      if (provider && (entry.account === "" || dir(entry.account)) && clean)
        state.launch.push({ provider, account: entry.account, options: clean });
    }
  for (const provider of Provider.all) {
    const seenDirs = raw?.seen?.[provider];
    if (Array.isArray(seenDirs)) state.seen[provider] = seenDirs.filter(dir);
    const name = raw?.defaults?.[provider];
    if (agentName.valid(name) && name !== "default") state.defaults[provider] = name;
  }
  return state;
}
const snapshot = (files: Files): Snapshot => ({ ...files, rows: inventory.decode(files.inventory) });
const base = () =>
  join(process.env.CORGI_ENV_BASE ?? process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "corgi");
export const path = () => join(base(), "accounts.json");
export const statePath = () => join(base(), "account-state.json");
const encode = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const write = (file: string, value: unknown) => os.atomicWrite(file, encode(value), 0o600, false);
function json(file: string) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
function stamp(file: string) {
  const s = statSync(file, { throwIfNoEntry: false });
  return s ? `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}` : "";
}
let cache: { key: string; value: Snapshot } | null = null;
let locked = false;
function withLock<T>(body: () => T): T {
  if (locked) return body();
  mkdirSync(base(), { recursive: true, mode: 0o700 });
  const fd = openSync(join(base(), "accounts.lock"), "a", 0o600);
  try {
    const until = performance.now() + 3000;
    while (!flock(fd)) {
      if (performance.now() >= until) throw Error("AccountsBusy");
      Bun.sleepSync(5);
    }
    locked = true;
    try {
      return body();
    } finally {
      locked = false;
    }
  } finally {
    closeSync(fd);
  }
}
function version() {
  return [path(), stamp(path()), stamp(statePath())].join("\0");
}
// When both files change, the private file records the outstanding public
// write. A newer externally installed inventory takes precedence on recovery.
function commit(value: Files, publicChange: boolean, stateChange: boolean) {
  const state = { ...value.state, format: formats.accounts.current };
  if (publicChange && stateChange)
    write(statePath(), { ...state, pending: { before: stamp(path()), inventory: value.inventory } });
  if (publicChange) write(path(), value.inventory);
  if (stateChange) write(statePath(), state);
  cache = null;
}
function readDisk(replace: boolean): Snapshot {
  const meta = json(statePath());
  if (
    meta !== undefined &&
    (!meta || typeof meta !== "object" || Array.isArray(meta) || !formats.accounts.ancestors.includes(meta.format))
  )
    throw Error("UnsupportedAccountState");
  if (meta?.pending) {
    if (!locked) return withLock(() => readDisk(replace));
    if (meta.pending.before === stamp(path())) {
      inventory.decode(meta.pending.inventory);
      write(path(), meta.pending.inventory);
    }
    delete meta.pending;
    write(statePath(), meta);
  }
  let raw;
  try {
    raw = json(path());
  } catch (e) {
    if (!replace || !(e instanceof SyntaxError)) throw e;
  }
  const legacy =
    !meta &&
    (Array.isArray(raw?.accounts) ||
      (raw &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        Object.keys(raw).length > 0 &&
        !("accounts" in raw) &&
        Object.keys(raw).every(k => ["defaults", "forgotten", "removed", "launch"].includes(k))));
  // Before the inventory became accounts.json the development build stored it separately.
  const draft = !meta && (legacy || raw === undefined) ? json(join(base(), "account-inventory.json")) : undefined;
  if (legacy || draft !== undefined || (meta && meta.format !== formats.accounts.current)) {
    if (!locked) return withLock(() => readDisk(replace));
    const from = legacy || !meta ? formats.accounts.ancestors.at(-1)! : meta.format;
    const migrated = formats.accounts.up({ inventory: raw ?? { accounts: [] }, state: meta ?? {} }, from) as Files;
    const files = { inventory: migrated.inventory, state: privateState(migrated.state) };
    if (draft !== undefined) {
      const existing = inventory.decode(draft);
      const definitions = Object.entries(files.inventory.accounts);
      files.inventory = draft;
      for (const [key, definition] of definitions) {
        if (existing.some(a => a.provider === definition.provider && a.dir === inventory.directory(definition)))
          continue;
        put(files.inventory, key, definition);
      }
    }
    const result = snapshot(files);
    track(files.state, result.rows);
    commit(files, true, true);
    return result;
  }
  const state = privateState(meta);
  let value;
  try {
    value = snapshot({ inventory: raw === undefined ? { accounts: {} } : raw, state });
  } catch (error) {
    if (!replace) throw error;
    return snapshot({ inventory: { accounts: {} }, state });
  }
  if (track(state, value.rows) || (!meta && raw !== undefined)) {
    if (!locked) return withLock(() => readDisk(replace));
    commit(value, false, true);
  }
  return value;
}
export function read(strict = false): Snapshot {
  try {
    const key = version();
    if (!strict && cache?.key === key) return cache.value;
    const value = readDisk(false);
    cache = { key, value };
    return value;
  } catch (error) {
    if (strict || locked) throw error;
    return cache?.key.split("\0")[0] === path() ? cache.value : snapshot(empty());
  }
}
export function update<T>(edit: (files: Files) => T, replace = false): T {
  return withLock(() => {
    const before = readDisk(replace),
      files: Files = { inventory: structuredClone(before.inventory), state: structuredClone(before.state) };
    const result = edit(files);
    track(files.state, inventory.decode(files.inventory));
    const publicChange = replace || JSON.stringify(files.inventory) !== JSON.stringify(before.inventory),
      stateChange = JSON.stringify(files.state) !== JSON.stringify(before.state);
    // Record the format on first creation, even for an inventory-only import.
    commit(
      files,
      publicChange || (stateChange && !stamp(path())),
      stateChange || (!stamp(statePath()) && (publicChange || replace)),
    );
    return result;
  });
}
/** Prefer the requested key. Different providers may share a display name. */
export function put(doc: inventory.Document, wanted: string, definition: inventory.Definition): string {
  let key = wanted;
  if (Object.hasOwn(doc.accounts, key)) {
    key = definition.provider + "/" + wanted;
    for (let i = 2; Object.hasOwn(doc.accounts, key); i++) key = definition.provider + "/" + wanted + "-" + i;
  }
  Object.defineProperty(doc.accounts, key, {
    value: { ...definition, ...(key !== wanted && definition.label === undefined ? { label: wanted } : {}) },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return key;
}

export function reset() {
  cache = null;
}
