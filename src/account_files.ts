//! One atomic accounts.json. Only the local writer can carry directory ownership across imports.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { flock } from "./native_bridge";
import * as os from "./os";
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
type SplitDefault = { key: string; provider: Provider; dir: string; label?: string; hidden?: inventory.Definition };
type SplitState = State & LegacySettings & { format: string };
type SplitRollback = { sockets: string[]; format: string; defaults: SplitDefault[] };
export type ProjectedYolo = Record<string, boolean>;
type LegacyRollback = { sockets: string[]; projected_yolo?: Record<string, ProjectedYolo> };
type Retained = Files & { splitLaunch?: LegacySettings["launch"] };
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
const rollbackPath = () => join(base(), "accounts.before-rollback.json");
// A split build interprets accounts.before-rollback.json as an active legacy export.
// Keep its temporary directory mapping outside the files that build rewrites.
const splitPath = () => join(base(), "accounts.before-split-rollback.json");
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
  return [
    path(),
    stamp(path()),
    stamp(statePath()),
    stamp(rollbackPath()),
    stamp(splitPath()),
    stamp(profiles.path()),
  ].join("\0");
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
/** Resolve preferences once. Split inventories overrode individual fields. Older
 * releases stored complete options, so only replay changes to what they received. */
function importSettings(files: Files, settings: LegacySettings, saved?: Retained, split = false) {
  for (const provider of Provider.all) {
    const name = settings.defaults?.[provider];
    const valid = agentName.valid(name) && name !== "default";
    const entries = Object.entries(files.inventory.accounts).filter(([, a]) => a.provider === provider);
    const existing =
      entries.find(([, a]) => !a.dir) ??
      (split || saved ? entries.find(([, a]) => !inventory.directory(a)) : undefined);
    if (existing) {
      if (saved) inventory.setLabel(existing[0], existing[1], valid ? name : "", files.state);
    } else if (valid || oldOptions(settings.launch, provider, "")) {
      put(files, provider + "/default", { provider, dir: "", ...(valid ? { label: accountLabel.literal(name) } : {}) });
    }
  }
  const defaults = implicitDefaults(files);
  for (const def of Object.values(files.inventory.accounts)) {
    const dir = split || saved ? storedDir(def, defaults) : def.dir && accounts.canonical(def.dir);
    const prior = oldOptions(settings.launch, def.provider, dir);
    if (saved) {
      const current = inventory.primary(def);
      // Before the single-file format the rollback writer exported just state.launch.
      const exported = saved.splitLaunch
        ? (oldOptions(saved.splitLaunch, def.provider, dir) ?? options.empty())
        : current;
      const next = inventory.effective({ ...current, ...inventory.overrides(exported, prior ?? options.empty()) });
      if (current.model !== next.model)
        inventory.setPinned(
          files.state,
          def.provider,
          dir,
          inventory.isNonFrontier(files.state, def.provider, dir, next.model, current.model),
        );
      inventory.setOptions(def, next);
    } else if (prior) {
      for (const [key, value] of Object.entries(inventory.overrides(options.empty(), prior)))
        if (!Object.hasOwn(def, key)) Object.assign(def, { [key]: value });
    }
  }
}
function fromSplit(doc: unknown, meta: SplitState, rollback?: SplitRollback): Files {
  const { local, ...inventory } = formats.accounts.up({ inventory: doc, state: meta }, meta.format) as Stored;
  const files = { inventory, state: localState(local) };
  for (const entry of rollback?.defaults ?? []) {
    if (entry.hidden) {
      put(files, entry.key, entry.hidden);
      continue;
    }
    const def = inventory.accounts[entry.key];
    if (!def || def.provider !== entry.provider || def.dir !== entry.dir) continue;
    def.dir = "";
    if (entry.label !== undefined && def.label === entry.label) delete def.label;
  }
  importSettings(files, local, undefined, true);
  return files;
}
/** Restore keyed-only settings for registrations the older daemon kept. Its
 * additions, removals, names and account preferences come from its file. */
function fromLegacy(raw: unknown, saved?: Retained): Files {
  const { local, ...doc } = formats.accounts.up(
    { inventory: legacyAccounts(raw), state: saved?.state ?? {} },
    null,
  ) as Stored;
  // Names entered on the older release are literal, including any Markdown punctuation.
  for (const a of Object.values(doc.accounts)) if (a.label !== undefined) a.label = accountLabel.literal(a.label);
  const files = { inventory: doc, state: localState(local) };
  if (!saved) {
    importSettings(files, local);
    return files;
  }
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
  for (const [key, a] of Object.entries(doc.accounts)) {
    const old = prior.get(identity(a));
    if (!old) added.push([key, a]);
    else {
      inventory.setLabel(old[0], old[1], accountLabel.name(key, a.label), files.state);
      kept.push(old);
    }
  }
  // Provider default directories are implicit in an older release.
  const defaults = implicitDefaults(saved);
  for (const [key, definition] of Object.entries(saved.inventory.accounts)) {
    if (storedDir(definition, defaults)) continue;
    kept.push([key, definition]);
  }
  files.inventory = { accounts: Object.fromEntries(kept) };
  for (const [key, a] of added) put(files, key, a);
  importSettings(files, local, saved);
  return files;
}

/** A private copy retains fields an unversioned writer cannot carry. Write
 * it first so either public file can be recovered after an interruption. */
function exportLegacy(files: Files, { sockets, projected_yolo }: LegacyRollback) {
  const defaults: Partial<Record<Provider, string>> = {},
    launch: NonNullable<LegacySettings["launch"]> = [],
    registrations: [string, inventory.Definition][] = [];
  const implicit = implicitDefaults(files);
  for (const [key, account] of Object.entries(files.inventory.accounts)) {
    const label = inventory.nameOf(key, account);
    const dir = storedDir(account, implicit);
    const settings = inventory.primary(account);
    if (settings.flags || settings.env.length || settings.model || settings.effort)
      launch.push({ provider: account.provider, account: dir, options: settings });
    if (dir) registrations.push([key, { ...account, label }]);
    else if (label) defaults[account.provider] = label;
  }
  const legacy = formats.accounts.down(
    { local: { ...files.state, defaults, launch }, accounts: Object.fromEntries(registrations) },
    null,
  ) as { inventory: unknown };
  const legacyProfiles = profiles.projection(files);
  write(rollbackPath(), {
    sockets,
    projected_yolo,
    profiles: legacyProfiles,
    ...files.inventory,
    local: files.state,
    format: formats.accounts.current,
  });
  write(profiles.path(), legacyProfiles);
  write(path(), legacy.inventory);
  rmSync(statePath(), { force: true });
  rmSync(splitPath(), { force: true });
  cache = null;
}
function retained(): Retained | undefined {
  const saved = json(rollbackPath());
  if (!saved) return undefined;
  const value = saved.state
    ? { ...fromSplit(saved.inventory, saved.state), splitLaunch: saved.state.launch ?? [] }
    : { inventory: { accounts: saved.accounts }, state: localState(saved.local) };
  if (!saved.state && saved.format !== formats.accounts.current) throw Error("UnsupportedAccountState");
  inventory.decode(value.inventory);
  return value;
}

type Toggles = Pick<Runtime, "agent_yolo" | "account_yolo">;
/** The older toggle is keyed by directory alone. A disagreement between
 * providers must never grant bypass to one that did not request it. */
function ambiguousYolo(rows: inventory.Account[]) {
  const values = new Map<string, boolean | undefined>(),
    conflicts = new Set<string>();
  for (const { dir, options } of rows) {
    if (!dir) continue;
    if (values.has(dir) && values.get(dir) !== options.yolo) conflicts.add(dir);
    values.set(dir, options.yolo);
  }
  return conflicts;
}
const yoloKey = (a: inventory.Account) => a.provider + "\0" + a.dir;
function yoloSnapshot(rows: inventory.Account[], conflicts = ambiguousYolo(rows)): ProjectedYolo {
  const settings: ProjectedYolo = {};
  for (const row of rows)
    if (row.options.yolo !== undefined && !conflicts.has(row.dir)) settings[yoloKey(row)] = row.options.yolo;
  return settings;
}
/** Older daemons read primary YOLO toggles from the session. Project effective
 * inventory values into the outgoing copy without changing the live runtime. */
export function projectYolo(target: Toggles) {
  const defaults = { ...target.agent_yolo };
  const named = new Set(target.account_yolo);
  const rows = read().rows;
  const conflicts = ambiguousYolo(rows);
  for (const { provider, dir, options } of rows) {
    if (options.yolo === undefined) continue;
    if (!dir) defaults[provider] = options.yolo;
    else if (options.yolo && !conflicts.has(dir)) named.add(dir);
    else named.delete(dir);
  }
  target.agent_yolo = defaults;
  target.account_yolo = [...named];
  return yoloSnapshot(rows, conflicts);
}
function restoreYolo(doc: inventory.Document, runtime: Toggles, projected: ProjectedYolo) {
  const rows = inventory.decode(doc);
  const conflicts = ambiguousYolo(rows);
  for (const row of rows) {
    if (conflicts.has(row.dir)) continue;
    const previous = row.options.yolo;
    if (previous === undefined) continue;
    const enabled = row.dir ? runtime.account_yolo.includes(row.dir) : runtime.agent_yolo[row.provider];
    // A CLI refresh or another returning session may already have changed the account.
    // Only replay a toggle that differs from what this session received.
    if (enabled === previous || projected[yoloKey(row)] !== previous) continue;
    const def = doc.accounts[row.key];
    // The older release stores named presets independently from the primary.
    if (def.launches && def.launches.default !== null) (def.launches.default ??= {}).yolo = enabled;
    else {
      for (const launch of Object.values(def.launches ?? {})) if (launch) launch.yolo ??= previous;
      def.yolo = enabled;
    }
  }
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
function exportSplit(files: Files, sockets: string[], target: string) {
  // XXX: Remove for next protocol bump. These builds required absolute default directories.
  const pair = formats.accounts.down({ ...files.inventory, local: files.state }, target) as Files;
  const implicit_defaults: SplitDefault[] = [];
  for (const [key, def] of Object.entries(pair.inventory.accounts)) {
    if (def.dir) continue;
    const dir = accounts.directory(def.provider, "");
    const entry: SplitDefault = { key, provider: def.provider, dir };
    // The split reader rejects a second account at the same absolute directory.
    if (
      Object.values(pair.inventory.accounts).some(a => a.dir && a.provider === def.provider && !inventory.directory(a))
    ) {
      implicit_defaults.push({ ...entry, hidden: def });
      delete pair.inventory.accounts[key];
      continue;
    }
    if (def.label === undefined) {
      const taken = new Set(Object.keys(def.launches ?? {}));
      entry.label = def.label = agentName.available(adapter(def.provider).label, taken);
    }
    def.dir = dir;
    implicit_defaults.push(entry);
  }
  inventory.decode(pair.inventory);
  write(splitPath(), { sockets, format: target, defaults: implicit_defaults });
  write(statePath(), { ...pair.state, format: target });
  write(path(), pair.inventory);
  cache = null;
}
/** Publish the format the incoming executable reads, after it accepts the
 * handoff. A failed start restores the current format from the same files. */
export function prepareRollback(socket: string, readable: readonly string[] = [], projected?: ProjectedYolo): boolean {
  const target = formats.accounts.ancestors.find(id => readable.includes(id)) ?? null;
  if (target === formats.accounts.current || (!stamp(path()) && !stamp(statePath()))) return false;
  return withLock(() => {
    const raw = json(path());
    if (target === null && isLegacy(raw) && !stamp(statePath())) {
      const saved = json(rollbackPath());
      if (!saved || saved.sockets.includes(socket)) return false;
      if (saved.state || saved.format === formats.accounts.current)
        (saved.projected_yolo ??= {})[socket] = projected ?? yoloSnapshot(readDisk(false).rows);
      write(rollbackPath(), { ...saved, sockets: [...saved.sockets, socket] });
      cache = null;
      return true;
    }
    if (target !== null && stamp(statePath())) {
      const split = json(splitPath()) as SplitRollback | undefined;
      if (split) {
        if (split.sockets.includes(socket)) return false;
        if (split.format === target || readable.includes(split.format)) {
          write(splitPath(), { ...split, sockets: [...split.sockets, socket] });
          cache = null;
          return true;
        }
        const files = readDisk(false);
        try {
          exportSplit(files, [...split.sockets, socket], target);
        } catch (error) {
          finishRollback(socket);
          throw error;
        }
        return true;
      }
    }
    const files = readDisk(false);
    if (target === null) {
      try {
        exportLegacy(files, { sockets: [socket], projected_yolo: { [socket]: projected ?? yoloSnapshot(files.rows) } });
      } catch (error) {
        finishRollback(socket);
        throw error;
      }
    } else {
      try {
        exportSplit(files, [socket], target);
      } catch (error) {
        finishRollback(socket);
        throw error;
      }
    }
    return true;
  });
}
/** On activation, restore the keyed inventory including edits by the older
 * build. Other newer processes can read the legacy projection in place. */
export function finishRollback(socket: string, runtime?: Toggles): void {
  if (!stamp(rollbackPath()) && !stamp(splitPath())) return;
  withLock(() => {
    const split = json(splitPath()) as SplitRollback | undefined;
    if (split?.sockets.includes(socket)) {
      const sockets = split.sockets.filter(s => s !== socket);
      if (sockets.length) {
        write(splitPath(), { ...split, sockets });
        cache = null;
        return;
      }
      commit(readDisk(false));
      rmSync(splitPath(), { force: true });
      return;
    }
    const saved = json(rollbackPath());
    if (!saved?.sockets.includes(socket)) return;
    const sockets = saved.sockets.filter((s: string) => s !== socket);
    const files = sockets.length ? null : readDisk(false);
    const projected = saved.projected_yolo?.[socket];
    if (runtime && projected)
      restoreYolo(
        files?.inventory ?? (saved.state ? saved.inventory : { accounts: saved.accounts }),
        runtime,
        projected,
      );
    if (!files) {
      delete saved.projected_yolo?.[socket];
      write(rollbackPath(), { ...saved, sockets });
      cache = null;
      return;
    }
    commit(files);
    rmSync(profiles.path(), { force: true });
    rmSync(rollbackPath(), { force: true });
  });
}
function readDisk(replace: boolean): Snapshot {
  if (!stamp(profiles.path()) || stamp(rollbackPath()) || stamp(splitPath())) return readAccounts(replace);
  if (!locked) return withLock(() => readDisk(replace));
  const before = readAccounts(replace);
  if (before.state.readonly) return before;
  if (!before.state.presets_imported) {
    const legacy = legacyProfiles();
    const migrated = { inventory: before.inventory, state: before.state };
    for (const p of legacy) {
      if (!p.account && !implicitDefaults(migrated).has(p.provider))
        put(migrated, p.provider + "/default", { provider: p.provider, dir: "" });
    }
    profiles.migrate(migrated, [], legacy);
    migrated.state.presets_imported = true;
    const value = snapshot(migrated);
    track(value.state, value.rows);
    commit(migrated);
  }
  rmSync(profiles.path(), { force: true });
  return readAccounts(replace);
}
function readAccounts(replace: boolean): Snapshot {
  let raw;
  try {
    raw = json(path());
  } catch (e) {
    if (!replace || !(e instanceof SyntaxError)) throw e;
  }
  if (raw?.format !== undefined && raw.format !== formats.accounts.current) throw Error("UnsupportedAccountState");
  const backup = retained();
  // XXX: Remove for next protocol bump. A committed single file wins over a stale sidecar.
  if (stamp(statePath())) {
    if (!locked) return withLock(() => readDisk(replace));
    if (raw?.format === formats.accounts.current) {
      rmSync(statePath(), { force: true });
      rmSync(splitPath(), { force: true });
    } else {
      const meta = json(statePath());
      if (!meta || !formats.accounts.ancestors.slice(1).includes(meta.format)) throw Error("UnsupportedAccountState");
      if (replace) return snapshot({ inventory: { accounts: {} }, state: localState(meta) });
      if (meta.pending?.before === stamp(path())) raw = meta.pending.inventory;
      const split = json(splitPath());
      const files = fromSplit(raw ?? { accounts: {} }, meta, split);
      const result = snapshot(files);
      track(files.state, result.rows);
      if (!split) commit(files);
      return result;
    }
  }
  if (isLegacy(raw)) {
    if (!locked) return withLock(() => readDisk(replace));
    const files = fromLegacy(raw, backup);
    if (backup) {
      const previous = profiles.parse(json(rollbackPath()).profiles);
      profiles.migrate(files, previous, legacyProfiles(previous));
    }
    const result = snapshot(files);
    track(files.state, result.rows);
    if (!backup) commit(files);
    return result;
  }
  const state = localState(raw?.local ?? backup?.state);
  let value;
  try {
    const { format: _format, local: _local, ...doc } = raw === undefined ? { accounts: {} } : raw;
    value = snapshot({ inventory: doc, state });
  } catch (error) {
    if (!replace) throw error;
    return snapshot({ inventory: { accounts: {} }, state });
  }
  if (track(state, value.rows) && !state.readonly && !backup) {
    if (!locked) return withLock(() => readDisk(replace));
    commit(value);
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
    if (!replace && before.state.readonly && (publicChange || (stateChange && files.state.readonly)))
      throw Error("InventoryReadOnly");
    const rollback = json(rollbackPath());
    if (rollback) {
      if (publicChange || (stateChange && !passive)) exportLegacy(files, rollback);
      return result;
    }
    if (publicChange || stateChange) {
      const split = json(splitPath()) as SplitRollback | undefined;
      if (split) exportSplit(files, split.sockets, split.format);
      else commit(files);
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
