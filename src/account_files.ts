//! One atomic accounts.json. Only the local writer can carry directory ownership across imports.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { flock } from "./native_bridge";
import * as os from "./os";
import * as build_id from "./build_id";
import * as updates from "./updates";
import * as formats from "./persist/state_formats";
import * as accounts from "./accounts";
import * as inventory from "./account_inventory";
import * as profiles from "./agent_profiles";
import { Provider, adapter } from "./providers";
import * as options from "./agent_options";
import * as agentName from "./agent_name";
import * as accountLabel from "./account_label";
import * as text from "./text";
import type { Runtime } from "./runtime";

export type SeenModels = { provider: Provider; account: string; models: string[] };
export type PinnedModel = { provider: Provider; account: string; launch?: string };
export type State = {
  preset_ids?: Record<string, string>;
  presets_imported?: true;
  readonly?: string;
  seen_models?: SeenModels[];
  pinned_models?: PinnedModel[];
  owners: { provider: Provider; dir: string; created: string }[];
  // A running agent cannot re-register a directory omitted by a later replacement.
  seen: Partial<Record<Provider, string[]>>;
  forgotten: string[];
  removed: { provider: Provider; dir: string; name: string; inventory?: string; definition?: inventory.Definition }[];
};
type LegacySettings = {
  defaults?: Partial<Record<Provider, string>>;
  launch?: { provider: Provider; account: string; options: options.Options }[];
};
type SplitState = State & LegacySettings & { format: string };
type Stored = inventory.Document & { local: Partial<State> & LegacySettings };
export type Files = { inventory: inventory.Document; state: State };
type Snapshot = Files & { rows: inventory.Account[] };
const empty = (): Files => ({
  inventory: { accounts: {} },
  state: { owners: [], seen: {}, forgotten: [], removed: [] },
});
export const seen = (state: State, provider: Provider, dir: string) => state.seen[provider]?.includes(dir) === true;
function track(state: State, rows: inventory.Account[]) {
  let changed = false;
  for (const { provider, dir } of rows) {
    if (!dir || seen(state, provider, dir)) continue;
    (state.seen[provider] ??= []).push(dir);
    changed = true;
  }
  // A renamed preset can retain the hash of a name an exporter later reuses.
  const reserved = new Set(Object.values(state.preset_ids ?? {}));
  if (reserved.size)
    for (const account of rows)
      for (const launch of account.launches ?? []) {
        if (launch.primary || state.preset_ids?.[launch.id] || !reserved.has(launch.id)) continue;
        state.preset_ids![launch.id] = randomUUID();
        changed = true;
      }
  return changed;
}
export function validOwner(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > 120 || /[\x00-\x1f\x7f-\x9f]/.test(name)) return null;
  return name;
}
function localState(raw: Partial<State> | null): State {
  const state = empty().state;
  if (raw?.presets_imported === true) state.presets_imported = true;
  const owner = validOwner(raw?.readonly);
  if (owner) state.readonly = owner;
  if (raw?.preset_ids)
    state.preset_ids = Object.fromEntries(
      Object.entries(raw.preset_ids).filter(
        ([key, id]) => key.startsWith("inventory-") && typeof id === "string" && profiles.validId(id),
      ),
    );
  if (Array.isArray(raw?.forgotten)) state.forgotten = raw.forgotten.filter(d => typeof d === "string");
  const dir = (value: unknown) => typeof value === "string" && isAbsolute(value);
  if (Array.isArray(raw?.owners))
    state.owners = raw.owners.filter(a => Provider.parse(a?.provider) && dir(a.dir) && typeof a.created === "string");
  if (Array.isArray(raw?.removed))
    state.removed = raw.removed.filter(a => Provider.parse(a?.provider) && dir(a.dir) && agentName.valid(a.name));
  if (Array.isArray(raw?.seen_models)) {
    const byAccount = new Map<string, SeenModels>();
    for (const entry of raw.seen_models) {
      const provider = Provider.parse(entry?.provider);
      if (!provider || (entry.account !== "" && !dir(entry.account)) || !Array.isArray(entry.models)) continue;
      const models = entry.models.filter(
        (m: unknown): m is string =>
          typeof m === "string" && m.length > 0 && text.byteLength(m) <= 512 && !/[\s\x00-\x1f\x7f]/.test(m),
      );
      if (!models.length) continue;
      const key = `${provider}\0${entry.account}`;
      if (byAccount.size >= 64 && !byAccount.has(key)) continue;
      const existing = byAccount.get(key);
      const merged = [...new Set([...(existing?.models ?? []), ...models])].slice(0, 128);
      byAccount.set(key, { provider, account: entry.account, models: merged });
    }
    if (byAccount.size) state.seen_models = [...byAccount.values()];
  }
  if (Array.isArray(raw?.pinned_models)) {
    const seenPins = new Set<string>();
    const pins: PinnedModel[] = [];
    for (const entry of raw.pinned_models) {
      const provider = Provider.parse(entry?.provider);
      if (!provider || (entry.account !== "" && !dir(entry.account))) continue;
      if (entry.launch !== undefined && (!agentName.valid(entry.launch) || entry.launch === "default")) continue;
      const key = `${provider}\0${entry.account}\0${entry.launch ?? ""}`;
      if (seenPins.has(key)) continue;
      seenPins.add(key);
      pins.push({
        provider,
        account: entry.account,
        ...(entry.launch !== undefined ? { launch: entry.launch } : {}),
      });
    }
    if (pins.length) state.pinned_models = pins;
  }
  for (const provider of Provider.all) {
    const seenDirs = raw?.seen?.[provider];
    if (Array.isArray(seenDirs)) state.seen[provider] = seenDirs.filter(dir);
  }
  return state;
}
const snapshot = (files: Files): Snapshot => ({ ...files, rows: inventory.decode(files.inventory) });
const base = () =>
  join(process.env.CORGI_ENV_BASE ?? process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "corgi");
export const path = () => join(base(), "accounts.json");
// XXX: Remove for next protocol bump. Only builds with a split inventory use this path.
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
/** Older launchers skipped malformed rows. Keep the original bytes before importing the readable ones. */
function preserve(file: string, source: string) {
  const backup = file + ".unreadable-" + Bun.hash(source).toString(16);
  if (!stamp(backup)) os.atomicWrite(backup, source, 0o600, false);
}
function legacyAccounts(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("accounts" in raw) || !Array.isArray(raw.accounts)) return raw;
  const rows = raw.accounts.filter(
    a =>
      Provider.parse(a?.provider) &&
      accounts.valid(a.name) &&
      typeof a.dir === "string" &&
      isAbsolute(a.dir) &&
      !a.dir.includes("\0"),
  );
  if (rows.length === raw.accounts.length) return raw;
  preserve(path(), readFileSync(path(), "utf8"));
  return { ...raw, accounts: rows };
}
function legacyProfiles(): profiles.Profile[] {
  const path = profiles.path();
  if (!stamp(path)) return [];
  const source = readFileSync(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const rows = Array.isArray(raw) ? profiles.parse(raw) : [];
  if (!Array.isArray(raw) || rows.length !== raw.length) preserve(path, source);
  return rows;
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
  return [path(), stamp(path()), stamp(statePath()), stamp(profiles.path())].join("\0");
}
function commit(files: Files) {
  const local = Object.fromEntries(
    Object.entries(files.state).filter(([, value]) => typeof value !== "object" || Object.keys(value).length > 0),
  );
  write(path(), { ...files.inventory, format: formats.accounts.current, local });
  cache = null;
  if (stamp(statePath())) rmSync(statePath(), { force: true });
}

/** A named folder remains distinct from the implicit default even while the provider uses it as home. */
function storedDir(def: inventory.Definition, defaults: Set<Provider>) {
  return def.dir && defaults.has(def.provider) ? accounts.canonical(def.dir) : inventory.directory(def);
}
function implicitDefaults(files: Files) {
  return new Set(
    Object.values(files.inventory.accounts)
      .filter(a => !a.dir)
      .map(a => a.provider),
  );
}
function oldOptions(launch: LegacySettings["launch"], provider: Provider, dir: string) {
  return Array.isArray(launch)
    ? options.read(launch.find(l => l?.provider === provider && l.account === dir)?.options)
    : null;
}
/** Split inventories override individual fields. Older releases store complete options. */
function importSettings(files: Files, settings: LegacySettings, split = false) {
  for (const provider of Provider.all) {
    const name = settings.defaults?.[provider];
    const valid = agentName.valid(name) && name !== "default";
    const existing = Object.values(files.inventory.accounts).some(
      a => a.provider === provider && (!a.dir || (split && !inventory.directory(a))),
    );
    if (!existing && (valid || oldOptions(settings.launch, provider, ""))) {
      put(files, provider + "/default", { provider, dir: "", ...(valid ? { label: accountLabel.literal(name) } : {}) });
    }
  }
  const defaults = implicitDefaults(files);
  for (const def of Object.values(files.inventory.accounts)) {
    const dir = split ? storedDir(def, defaults) : def.dir && accounts.canonical(def.dir);
    const prior = oldOptions(settings.launch, def.provider, dir);
    if (prior) {
      for (const [key, value] of Object.entries(inventory.overrides(options.empty(), prior)))
        if (!Object.hasOwn(def, key)) Object.assign(def, { [key]: value });
    }
  }
}
function fromSplit(doc: unknown, meta: SplitState): Files {
  const { local, ...inventory } = formats.accounts.up({ inventory: doc, state: meta }, meta.format) as Stored;
  const files = { inventory, state: localState(local) };
  importSettings(files, local, true);
  return files;
}
function fromLegacy(raw: unknown): Files {
  const { local, ...doc } = formats.accounts.up({ inventory: legacyAccounts(raw), state: {} }, null) as Stored;
  // Older builds accept literal names and remember only the identity of a forgotten account.
  for (const a of Object.values(doc.accounts)) if (a.label !== undefined) a.label = accountLabel.literal(a.label);
  const state = localState({ owners: local.owners, forgotten: local.forgotten, removed: local.removed });
  state.removed = state.removed.map(({ provider, dir, name }) => {
    const saved = oldOptions(local.launch, provider, dir);
    if (!saved) return { provider, dir, name };
    const definition = {
      provider,
      dir,
      label: accountLabel.literal(name),
      ...inventory.overrides(options.empty(), saved),
    };
    return { provider, dir, name, definition };
  });
  const files = { inventory: doc, state };
  importSettings(files, local);
  return files;
}

/** The old release can restore a forgotten account by directory. A republished
 * definition supplies its current options but does not make it active again. */
function* legacyRows(files: Files, rows: inventory.Account[]) {
  for (const row of rows) {
    yield { ...row, key: accounts.suppressed(row, files.state) ? null : row.key };
  }
  for (const { provider, dir, name, definition } of files.state.removed) {
    if (rows.some(a => a.provider === provider && a.dir === dir)) continue;
    const options: inventory.Settings = { ...definition, ...definition?.launches?.default };
    yield { provider, dir, name, options, key: null };
  }
}
function exportLegacy(files: Files) {
  const defaults: Partial<Record<Provider, string>> = {},
    launch: NonNullable<LegacySettings["launch"]> = [],
    registrations: [string, inventory.Definition][] = [],
    forgotten = new Set(files.state.forgotten),
    removed: { provider: Provider; dir: string; name: string }[] = [];
  for (const { provider, dir, name, options, key } of legacyRows(files, inventory.decode(files.inventory, "stored"))) {
    const settings = inventory.effective(options);
    if (settings.flags || settings.env.length || settings.model || settings.effort)
      launch.push({ provider, account: dir, options: settings });
    if (key === null) {
      forgotten.add(dir);
      removed.push({ provider, dir, name });
    } else if (dir) registrations.push([key, { ...files.inventory.accounts[key], label: name }]);
    else if (name) defaults[provider] = name;
  }
  const legacy = formats.accounts.down(
    {
      local: { owners: files.state.owners, forgotten: [...forgotten], removed, defaults, launch },
      accounts: Object.fromEntries(registrations),
    },
    null,
  ) as { inventory: unknown };
  write(profiles.path(), profiles.projection(files));
  write(path(), legacy.inventory);
  rmSync(statePath(), { force: true });
  cache = null;
}

type Toggles = Pick<Runtime, "agent_yolo" | "account_yolo">;
/** The older session has one toggle per named directory, even for an account
 * that can only be restored later. Conflicting providers must default to off. */
export function projectYolo(target: Toggles) {
  const defaults = { ...target.agent_yolo };
  const named = new Set(target.account_yolo);
  const values = new Map<string, boolean | undefined>();
  const files = read();
  for (const {
    provider,
    dir,
    options: { yolo },
  } of legacyRows(files, files.rows)) {
    if (dir) values.set(dir, values.has(dir) && values.get(dir) !== yolo ? false : yolo);
    else if (yolo !== undefined) defaults[provider] = yolo;
  }
  for (const [dir, yolo] of values) {
    if (yolo) named.add(dir);
    else if (yolo === false) named.delete(dir);
  }
  target.agent_yolo = defaults;
  target.account_yolo = [...named];
}
function isLegacy(raw: unknown): boolean {
  return (
    Array.isArray((raw as { accounts?: unknown } | null)?.accounts) ||
    (!!raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.keys(raw).length > 0 &&
      Object.keys(raw).every(k => ["defaults", "forgotten", "removed", "launch"].includes(k)))
  );
}
function exportSplit(files: Files, target: string) {
  // XXX: Remove for next protocol bump. These builds required absolute default directories.
  const pair = formats.accounts.down({ ...files.inventory, local: files.state }, target) as Files;
  for (const [key, def] of Object.entries(pair.inventory.accounts)) {
    if (def.dir) continue;
    const dir = accounts.directory(def.provider, "");
    // The split reader rejects a second account at the same absolute directory.
    if (
      Object.values(pair.inventory.accounts).some(a => a.dir && a.provider === def.provider && !inventory.directory(a))
    ) {
      delete pair.inventory.accounts[key];
      continue;
    }
    if (def.label === undefined) {
      const taken = new Set(Object.keys(def.launches ?? {}));
      def.label = agentName.available(adapter(def.provider).label, taken);
    }
    def.dir = dir;
  }
  inventory.decode(pair.inventory);
  write(statePath(), { ...pair.state, format: target });
  write(path(), pair.inventory);
  cache = null;
}
/** Publish the older format after preflight. Only a failed activation can undo
 * the writes. A later upgrade always imports the older files from scratch. */
export function prepareRollback(readable: readonly string[] = []): (() => void) | null {
  const target = formats.accounts.ancestors.find(id => readable.includes(id)) ?? null;
  if (target === formats.accounts.current || (!stamp(path()) && !stamp(statePath()))) return null;
  return withLock(() => {
    const files = readDisk();
    if (files.format === target) return null;
    const original = [path(), statePath(), profiles.path()].map(file => {
      const before = stamp(file);
      return { file, before, contents: before ? readFileSync(file) : null };
    });
    function restore() {
      cache = null;
      for (const { file, before, contents } of original) {
        if (stamp(file) === before) continue;
        if (contents === null) rmSync(file, { force: true });
        else os.atomicWrite(file, contents, 0o600, false);
      }
    }
    try {
      if (target === null) exportLegacy(files);
      else exportSplit(files, target);
    } catch (error) {
      restore();
      throw error;
    }
    const published = version();
    return () =>
      withLock(() => {
        if (version() === published) restore();
      });
  });
}

type Write = "activate" | "replace" | "edit";
/** An old command can still create the first account or finish an edit without
 * taking our lock. Retry from disk if it saved while we checked. */
function readForWrite(mode: Write) {
  const first = !stamp(path());
  if (!first && mode === "edit") return readDisk(mode);
  const before = version(),
    files = readDisk(mode);
  if (
    (first || files.format !== formats.accounts.current) &&
    (!updates.canMigrateAccounts(build_id.self()) || version() !== before)
  )
    throw Error("UpdateInProgress");
  return files;
}
/** Migrate before the daemon or a standalone account command starts writing. */
export function activate(): void {
  withLock(() => {
    const files = readForWrite("activate");
    if (files.format !== formats.accounts.current) commit(files);
    if (files.state.presets_imported) rmSync(profiles.path(), { force: true });
    // XXX: Remove for next protocol bump. Discard snapshots left by development builds.
    for (const name of ["accounts.before-rollback.json", "accounts.before-split-rollback.json"])
      rmSync(join(base(), name), { force: true });
  });
}
/** The daemon already holds off reload during removal. A standalone CLI must
 * keep the updater out from sign-out through the inventory write. */
export async function holdActivation() {
  const exe = build_id.self(),
    root = updates.managed(updates.release(exe), exe);
  if (root) return { [Symbol.dispose]: await updates.setupLock(root, 3000) };
}
function readDisk(mode: Write | "read" = "read"): Snapshot & { format: string | null } {
  const replace = mode === "replace";
  let raw;
  try {
    raw = json(path());
  } catch (e) {
    if (!replace || !(e instanceof SyntaxError)) throw e;
  }
  if (raw?.format !== undefined && raw.format !== formats.accounts.current) throw Error("UnsupportedAccountState");
  let files: Files;
  let format: string | null = formats.accounts.current;
  const split = stamp(statePath()) && raw?.format !== formats.accounts.current;
  const legacy = isLegacy(raw) || (raw === undefined && stamp(profiles.path()));
  if (split || legacy) {
    if (mode === "edit") throw Error("UpdateInProgress");
    if (!locked) return withLock(() => readDisk(mode));
  }
  if (split) {
    const meta = json(statePath());
    if (!meta || !formats.accounts.ancestors.slice(1).includes(meta.format)) throw Error("UnsupportedAccountState");
    if (meta.pending?.before === stamp(path())) raw = meta.pending.inventory;
    format = meta.format;
    files = replace
      ? { inventory: { accounts: {} }, state: localState(meta) }
      : fromSplit(raw ?? { accounts: {} }, meta);
  } else if (legacy) {
    format = null;
    files = fromLegacy(raw ?? { accounts: [] });
  } else {
    // A committed single file wins over a stale sidecar after an interrupted migration.
    if (stamp(statePath())) {
      if (!locked) return withLock(() => readDisk(mode));
      rmSync(statePath(), { force: true });
    }
    if (raw === null && !replace) throw Error("Invalid account inventory: document");
    const { format: _format, local, ...doc } = raw ?? { accounts: {} };
    files = { inventory: doc, state: localState(local) };
  }
  const importPresets = !files.state.readonly && !files.state.presets_imported && !!stamp(profiles.path());
  if (importPresets) {
    if (!locked) return withLock(() => readDisk(mode));
    const legacy = legacyProfiles();
    for (const p of legacy) {
      if (!p.account && !implicitDefaults(files).has(p.provider))
        put(files, p.provider + "/default", { provider: p.provider, dir: "" });
    }
    profiles.migrate(files, legacy);
    files.state.presets_imported = true;
  }
  let value;
  try {
    value = snapshot(files);
  } catch (error) {
    if (!replace) throw error;
    return { ...snapshot({ inventory: { accounts: {} }, state: files.state }), format };
  }
  const changed = track(value.state, value.rows);
  if (format === formats.accounts.current && (importPresets || (changed && !files.state.readonly))) {
    if (!locked) return withLock(() => readDisk(mode));
    commit(value);
    if (importPresets) rmSync(profiles.path(), { force: true });
  }
  return { ...value, format };
}
export function read(strict = false): Snapshot {
  try {
    const key = version();
    if (!strict && cache?.key === key) return cache.value;
    const value = readDisk();
    cache = { key, value };
    return value;
  } catch (error) {
    if (strict || locked) throw error;
    return cache?.key.split("\0")[0] === path() ? cache.value : snapshot(empty());
  }
}
export function readonlyOwner(): string | null {
  return read().state.readonly ?? null;
}
export function assertWritable(): void {
  if (withLock(() => readForWrite("edit")).state.readonly) throw Error("InventoryReadOnly");
}
export function unlock(): boolean {
  return update(pair => {
    if (!pair.state.readonly) return false;
    delete pair.state.readonly;
    return true;
  });
}
export function update<T>(edit: (files: Files) => T, replace = false): T {
  return withLock(() => {
    const before = readForWrite(replace ? "replace" : "edit"),
      files: Files = { inventory: structuredClone(before.inventory), state: structuredClone(before.state) };
    const result = edit(files);
    track(files.state, inventory.decode(files.inventory));
    const publicChange = replace || JSON.stringify(files.inventory) !== JSON.stringify(before.inventory),
      stateChange = JSON.stringify(files.state) !== JSON.stringify(before.state);
    if (!replace && before.state.readonly && (publicChange || (stateChange && files.state.readonly)))
      throw Error("InventoryReadOnly");
    if (publicChange || stateChange) {
      commit(files);
      if (files.state.presets_imported) rmSync(profiles.path(), { force: true });
    }
    return result;
  });
}
/** A replacement owns the account definitions. Keep local records out of the CLI output. */
export function replaceInventory(document: inventory.Document, readonly: string | null = null) {
  const owner = readonly === null ? null : validOwner(readonly);
  if (readonly !== null && !owner) throw Error("InvalidReadonlyOwner");
  update(pair => {
    pair.inventory = document;
    delete pair.state.pinned_models;
    if (pair.state.seen_models?.length) {
      const keep = new Set(Object.values(document.accounts).map(a => `${a.provider}\0${inventory.directory(a)}`));
      const pruned = pair.state.seen_models.filter(e => !e.account || keep.has(`${e.provider}\0${e.account}`));
      if (pruned.length) pair.state.seen_models = pruned;
      else delete pair.state.seen_models;
    }
    if (owner) pair.state.readonly = owner;
    else delete pair.state.readonly;
  }, true);
  return { path: path(), contents: encode(document) };
}
/** Removed accounts keep their keys so their launcher rows can be restored. */
export function put(files: Files, wanted: string, definition: inventory.Definition): [string, inventory.Definition] {
  const doc = files.inventory,
    dir = inventory.directory(definition),
    taken = new Set(Object.keys(doc.accounts));
  for (const removed of files.state.removed)
    if (removed.inventory && (removed.provider !== definition.provider || removed.dir !== dir))
      taken.add(removed.inventory);
  let key = wanted;
  if (taken.has(key)) {
    key = definition.provider + "/" + wanted;
    for (let i = 2; taken.has(key); i++) key = definition.provider + "/" + wanted + "-" + i;
  }
  Object.defineProperty(doc.accounts, key, {
    value: {
      ...definition,
      ...(definition.dir && key !== wanted && definition.label === undefined
        ? { label: accountLabel.literal(wanted) }
        : {}),
    },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return [key, doc.accounts[key]];
}

export function reset() {
  cache = null;
}
