//! accounts.json is the replaceable inventory. Ownership and local preferences
//! stay in account-state.json, outside documents supplied by external tools.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { flock } from "./native_bridge";
import * as os from "./os";
import * as formats from "./persist/state_formats";
import * as inventory from "./account_inventory";
import * as profiles from "./agent_profiles";
import { Provider, adapter } from "./providers";
import * as options from "./agent_options";
import * as agentName from "./agent_name";
import * as accountLabel from "./account_label";
import * as text from "./text";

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
function privateState(raw: Partial<State> | null): State {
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
const rollbackPath = () => join(base(), "accounts.before-rollback.json");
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
/** Older launchers skipped malformed rows. Keep their original bytes when importing the readable ones. */
function legacyProfiles(previous: profiles.Profile[] = []): profiles.Profile[] {
  const path = profiles.path();
  if (!stamp(path)) return [];
  const source = readFileSync(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const rows = Array.isArray(raw) ? profiles.parse(raw) : previous;
  if (!Array.isArray(raw) || rows.length !== raw.length) {
    const backup = path + ".unreadable-" + Bun.hash(source).toString(16);
    if (!stamp(backup)) os.atomicWrite(backup, source, 0o600, false);
  }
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
  return [path(), stamp(path()), stamp(statePath()), stamp(rollbackPath()), stamp(profiles.path())].join("\0");
}
// When both files change, the private file records the outstanding public
// write. A newer externally installed inventory takes precedence on recovery.
function commit(value: Files, publicChange: boolean, stateChange: boolean, format = formats.accounts.current) {
  const state = { ...value.state, format };
  if (publicChange && stateChange)
    write(statePath(), { ...state, pending: { before: stamp(path()), inventory: value.inventory } });
  if (publicChange) write(path(), value.inventory);
  if (stateChange) write(statePath(), state);
  cache = null;
}
/** Restore keyed-only settings for registrations the older daemon kept. Its
 * additions, removals, names and account preferences come from its file. */
function fromLegacy(raw: unknown, saved?: Files): Files {
  const migrated = formats.accounts.up({ inventory: raw, state: saved?.state ?? {} }, null) as Files;
  // Names entered on the older release are literal, including any Markdown punctuation.
  for (const a of Object.values(migrated.inventory.accounts))
    if (a.label !== undefined) a.label = accountLabel.literal(a.label);
  const files = { inventory: migrated.inventory, state: privateState(migrated.state) };
  if (!saved) return files;
  const identity = (a: { provider: Provider; dir: string }) => a.provider + "\0" + a.dir;
  const prior = new Map(Object.entries(saved.inventory.accounts).map(entry => [identity(entry[1]), entry]));
  // Owners of omitted directories have no row in the legacy file.
  files.state.owners.push(
    ...saved.state.owners.filter(
      owner => !prior.has(identity(owner)) && !files.state.owners.some(a => identity(a) === identity(owner)),
    ),
  );
  for (const removed of files.state.removed) {
    const old = saved.state.removed.find(a => identity(a) === identity(removed));
    const entry = prior.get(identity(removed));
    if (old?.definition) Object.assign(removed, { inventory: old.inventory, definition: old.definition });
    else if (entry) Object.assign(removed, { inventory: entry[0], definition: entry[1] });
  }
  // An older build may have restored an account it found on its removed list.
  for (const a of saved.state.removed)
    if (a.inventory && a.definition && !prior.has(identity(a))) prior.set(identity(a), [a.inventory, a.definition]);
  const kept: [string, inventory.Definition][] = [],
    added: [string, inventory.Definition][] = [];
  for (const [key, a] of Object.entries(migrated.inventory.accounts)) {
    const old = prior.get(identity(a));
    if (!old) added.push([key, a]);
    else {
      inventory.setLabel(old[0], old[1], accountLabel.name(key, a.label), files.state);
      kept.push(old);
    }
  }
  // Provider default directories are implicit in an older release.
  for (const [key, definition] of Object.entries(saved.inventory.accounts)) {
    if (inventory.directory(definition)) continue;
    const provider = definition.provider,
      current = files.state.defaults[provider],
      exported = accountLabel.name(key, definition.label);
    if (current !== exported) inventory.setLabel(key, definition, current ?? adapter(provider).label, files.state);
    else if (saved.state.defaults[provider] === undefined) delete files.state.defaults[provider];
    else files.state.defaults[provider] = saved.state.defaults[provider];
    kept.push([key, definition]);
  }
  files.inventory = { accounts: Object.fromEntries(kept) };
  for (const [key, a] of added) put(files, key, a);
  return files;
}

/** A private copy retains fields an unversioned writer cannot carry. Write
 * it first so either public file can be recovered after an interruption. */
function exportLegacy(files: Files, sockets: string[]) {
  const defaults = { ...files.state.defaults },
    registrations: [string, inventory.Definition][] = [];
  for (const [key, account] of Object.entries(files.inventory.accounts)) {
    const label = accountLabel.name(key, account.label);
    if (inventory.directory(account)) registrations.push([key, { ...account, label }]);
    else defaults[account.provider] = label;
  }
  const legacy = formats.accounts.down(
    { state: { ...files.state, defaults }, inventory: { accounts: Object.fromEntries(registrations) } },
    null,
  ) as { inventory: unknown };
  const legacyProfiles = profiles.projection(files);
  write(rollbackPath(), {
    sockets,
    profiles: legacyProfiles,
    inventory: files.inventory,
    state: { ...files.state, format: formats.accounts.current },
  });
  write(profiles.path(), legacyProfiles);
  write(path(), legacy.inventory);
  rmSync(statePath(), { force: true });
  cache = null;
}
function retained(): Files | undefined {
  const saved = json(rollbackPath());
  if (!saved) return undefined;
  const value = formats.accounts.up(saved, saved.state.format) as Files;
  inventory.decode(value.inventory);
  return { inventory: value.inventory, state: privateState(value.state) };
}

/** Publish the format the incoming executable reads, after it accepts the
 * handoff. A failed start restores the current format from the same files. */
export function prepareRollback(socket: string, readable: readonly string[] = []): boolean {
  const target = formats.accounts.ancestors.find(id => readable.includes(id)) ?? null;
  if (target === formats.accounts.current || (!stamp(path()) && !stamp(statePath()))) return false;
  return withLock(() => {
    const raw = json(path());
    if (target === null && Array.isArray(raw?.accounts) && !stamp(statePath())) {
      const saved = json(rollbackPath());
      if (!saved || saved.sockets.includes(socket)) return false;
      write(rollbackPath(), { ...saved, sockets: [...saved.sockets, socket] });
      return true;
    }
    const files = readDisk(false);
    if (target === null) {
      try {
        exportLegacy(files, [socket]);
      } catch (error) {
        finishRollback(socket);
        throw error;
      }
    } else {
      const pair = formats.accounts.down({ inventory: files.inventory, state: files.state }, target) as Files;
      commit(pair, JSON.stringify(pair.inventory) !== JSON.stringify(files.inventory), true, target);
    }
    return true;
  });
}
/** On activation, restore the keyed inventory including edits by the older
 * build. Other newer processes can read the legacy projection in place. */
export function finishRollback(socket: string): void {
  if (!stamp(rollbackPath())) return;
  withLock(() => {
    const saved = json(rollbackPath());
    if (!saved?.sockets.includes(socket)) return;
    const sockets = saved.sockets.filter((s: string) => s !== socket);
    if (sockets.length) {
      write(rollbackPath(), { ...saved, sockets });
      return;
    }
    const files = readDisk(false);
    commit(files, true, true);
    rmSync(profiles.path(), { force: true });
    rmSync(rollbackPath(), { force: true });
  });
}
function readDisk(replace: boolean): Snapshot {
  if (!stamp(profiles.path()) || stamp(rollbackPath())) return readAccounts(replace);
  if (!locked) return withLock(() => readDisk(replace));
  const before = readAccounts(replace);
  if (before.state.readonly) return before;
  if (!before.state.presets_imported) {
    const legacy = legacyProfiles();
    const migrated = { inventory: before.inventory, state: before.state };
    profiles.migrate(migrated, [], legacy);
    migrated.state.presets_imported = true;
    const value = snapshot(migrated);
    track(value.state, value.rows);
    commit(migrated, true, true);
  }
  rmSync(profiles.path(), { force: true });
  return readAccounts(replace);
}
function readAccounts(replace: boolean): Snapshot {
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
  const backup = retained();
  const legacy =
    (!meta || backup) &&
    (Array.isArray(raw?.accounts) ||
      (raw &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        Object.keys(raw).length > 0 &&
        !("accounts" in raw) &&
        Object.keys(raw).every(k => ["defaults", "forgotten", "removed", "launch"].includes(k))));
  if (legacy || (meta && meta.format !== formats.accounts.current)) {
    if (!locked) return withLock(() => readDisk(replace));
    const from = meta?.format ?? null;
    const migrated = legacy
      ? fromLegacy(raw, backup)
      : (formats.accounts.up({ inventory: raw ?? { accounts: {} }, state: meta }, from) as Files);
    const files = { inventory: migrated.inventory, state: privateState(migrated.state) };
    if (legacy && backup) {
      const previous = profiles.parse(json(rollbackPath()).profiles);
      profiles.migrate(files, previous, legacyProfiles(previous));
    }
    const result = snapshot(files);
    track(files.state, result.rows);
    if (!backup)
      commit(files, legacy || raw === undefined || JSON.stringify(files.inventory) !== JSON.stringify(raw), true);
    return result;
  }
  const state = privateState(meta ?? backup?.state);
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
export function readonlyOwner(): string | null {
  return read().state.readonly ?? null;
}
export function assertWritable(): void {
  if (readonlyOwner()) throw Error("InventoryReadOnly");
}
export function unlock(): boolean {
  return update(pair => {
    if (!pair.state.readonly) return false;
    delete pair.state.readonly;
    return true;
  });
}
export function update<T>(edit: (files: Files) => T, replace = false, passive = false): T {
  return withLock(() => {
    const before = readDisk(replace),
      files: Files = { inventory: structuredClone(before.inventory), state: structuredClone(before.state) };
    const result = edit(files);
    track(files.state, inventory.decode(files.inventory));
    const publicChange = replace || JSON.stringify(files.inventory) !== JSON.stringify(before.inventory),
      stateChange = JSON.stringify(files.state) !== JSON.stringify(before.state);
    if (!replace && before.state.readonly && publicChange) throw Error("InventoryReadOnly");
    const rollback = json(rollbackPath());
    if (rollback) {
      if (publicChange || (stateChange && !passive)) exportLegacy(files, rollback.sockets);
      return result;
    }
    // Record the format on first creation, even for an inventory-only import.
    commit(
      files,
      publicChange || (!passive && stateChange && !before.state.readonly && !stamp(path())),
      stateChange || (!stamp(statePath()) && (publicChange || replace)),
    );
    return result;
  });
}
/** Read the public bytes before another writer can replace them, including during rollback. */
export function replaceInventory(document: inventory.Document, readonly: string | null = null) {
  const owner = readonly === null ? null : validOwner(readonly);
  if (readonly !== null && !owner) throw Error("InvalidReadonlyOwner");
  return withLock(() => {
    update(pair => {
      pair.inventory = document;
      delete pair.state.pinned_models;
      if (pair.state.seen_models?.length) {
        const keep = new Set(Object.values(document.accounts).map(a => `${a.provider}\0${inventory.directory(a)}`));
        for (const l of pair.state.launch) keep.add(`${l.provider}\0${l.account}`);
        const pruned = pair.state.seen_models.filter(e => !e.account || keep.has(`${e.provider}\0${e.account}`));
        if (pruned.length) pair.state.seen_models = pruned;
        else delete pair.state.seen_models;
      }
      if (owner) pair.state.readonly = owner;
      else delete pair.state.readonly;
    }, true);
    const destination = path();
    return { path: destination, contents: readFileSync(destination, "utf8") };
  });
}
/** Removed accounts keep their keys so their launcher rows can be restored. */
export function put(files: Files, wanted: string, definition: inventory.Definition): void {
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
      ...(key !== wanted && definition.label === undefined ? { label: accountLabel.literal(wanted) } : {}),
    },
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function reset() {
  cache = null;
}
