//! The single machine-local account inventory installed by `corgi account refresh`.
import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { Provider, adapter } from "./providers";
import * as accounts from "./accounts";
import * as agentName from "./agent_name";
import * as accountLabel from "./account_label";
import * as agentOptions from "./agent_options";
import * as files from "./account_files";
import * as modelUpgrade from "./model_upgrade";

export type Settings = Partial<Omit<agentOptions.Options, "model" | "effort">> & {
  model?: string | null;
  effort?: agentOptions.Options["effort"] | null;
  yolo?: boolean;
};
const fields = ["flags", "env", "model", "effort", "yolo"] as const;
export function effective(settings: Settings = {}): agentOptions.Options {
  const { model, effort, flags = "", env = [] } = settings;
  return {
    flags,
    env: env.map(([key, value]) => [key, value]),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  };
}
/** Store only differences from the account, including an explicit reset to Auto. */
export function overrides(base: agentOptions.Options, options: agentOptions.Options): Settings {
  return {
    ...(base.flags !== options.flags ? { flags: options.flags } : {}),
    ...(JSON.stringify(base.env) !== JSON.stringify(options.env) ? { env: options.env } : {}),
    ...(base.model !== options.model ? { model: options.model ?? null } : {}),
    ...(base.effort !== options.effort ? { effort: options.effort ?? null } : {}),
  };
}
export type LaunchSettings = Settings & { label: string };
export type Launch = { name: string; id: string; options: Settings } & (
  { primary: true; label?: never } | { primary: false; label: string }
);
export type Account = {
  key: string;
  name: string;
  markdown?: string;
  provider: Provider;
  dir: string;
  command?: string[];
  options: Settings;
  launches?: Launch[];
};
export type Definition = Settings & {
  provider: Provider;
  dir: string;
  label?: string;
  command?: string[];
  // Only the reserved default may omit its label or be null.
  launches?: Record<string, LaunchSettings | (Settings & { label?: never }) | null>;
};
export type Document = { accounts: Record<string, Definition> };
export const launchId = (provider: Provider, key: string, launch: string) =>
  "inventory-" +
  createHash("sha256")
    .update(JSON.stringify([provider, key, launch]))
    .digest("hex")
    .slice(0, 32);
export const hidesDefault = (a?: Account) => a?.launches !== undefined && !a.launches.some(l => l.primary);
export function nameOf(key: string, definition: Definition) {
  return !definition.dir && definition.label === undefined ? "" : accountLabel.name(key, definition.label);
}
export function primary(definition: Definition): agentOptions.Options {
  return effective({ ...definition, ...definition.launches?.default });
}
/** Preserve where each override was set, including overrides on the default launch. */
export function setOptions(def: Definition, next: agentOptions.Options, yolo?: boolean) {
  const changes = overrides(primary(def), next);
  const own = def.launches?.default;
  for (const [key, value] of Object.entries(changes))
    Object.assign(own && Object.hasOwn(own, key) ? own : def, { [key]: value });
  if (yolo !== undefined) (own && own.yolo !== undefined ? own : def).yolo = yolo;
}
export function setLabel(key: string, definition: Definition, name: string, state: files.State) {
  if (!name) {
    if (!definition.dir) {
      delete definition.label;
      return;
    }
    name = adapter(definition.provider).label;
  }
  const before = nameOf(key, definition);
  if (before === name) return;
  const launches = definition.launches;
  if (launches && Object.hasOwn(launches, name)) {
    // The default follows the account name. Keep a colliding alternative under a free name.
    const taken = new Set(Object.keys(launches));
    const alternative = agentName.available(name, taken);
    const old = launchId(definition.provider, key, name),
      fresh = launchId(definition.provider, key, alternative);
    const ids = (state.preset_ids ??= {});
    ids[fresh] = ids[old] ?? old;
    delete ids[old];
    renamePinnedLaunch(state, definition.provider, directory(definition), name, alternative);
    definition.launches = Object.fromEntries(
      Object.entries(launches).map(([label, options]) => [label === name ? alternative : label, options]),
    );
  }
  const suffix = name.slice(before.length);
  const numbered =
    definition.label && name.startsWith(before) && /^-\d+$/.test(suffix) ? definition.label + suffix : null;
  definition.label =
    agentName.validLabel(numbered) && accountLabel.parse(numbered).text === name
      ? numbered
      : accountLabel.literal(name);
}
export const path = () => files.path();
export const directory = (a: Definition) => accounts.normalize(a.provider, a.dir);
const invalid = (field: string): never => {
  throw Error("Invalid account inventory: " + field);
};
function object(value: unknown, field: string, keys?: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  if (keys) for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(field + "." + key);
  return value as Record<string, unknown>;
}
/** Only account definitions are portable. Local records never come from an import. */
function imported(input: string) {
  const { accounts } = object(JSON.parse(input), "document", ["accounts", "format", "local"]);
  return { accounts };
}
export function parse(input: string): Account[] {
  return decode(imported(input));
}
function settings(item: Record<string, unknown>, field: string, provider: Provider): Settings {
  const { model, effort, yolo, ...rest } = item;
  const options = agentOptions.read({
    ...agentOptions.empty(),
    ...rest,
    ...(model != null ? { model } : {}),
    ...(effort != null ? { effort } : {}),
  });
  if (
    !options ||
    model === "" ||
    (yolo !== undefined && typeof yolo !== "boolean") ||
    options.env.some(([key]) => key === adapter(provider).accounts.env)
  )
    return invalid(field);
  return {
    ...(item.flags !== undefined ? { flags: options.flags } : {}),
    ...(item.env !== undefined ? { env: options.env } : {}),
    ...(model !== undefined ? { model: options.model ?? null } : {}),
    ...(effort !== undefined ? { effort: options.effort ?? null } : {}),
    ...(typeof yolo === "boolean" ? { yolo } : {}),
  };
}
export function decode(value: unknown, mode: "active" | "stored" = "active"): Account[] {
  const root = object(value, "document", ["accounts"]);
  const dirs = new Set<string>(),
    implicit = new Set<string>(),
    explicit = new Map<Provider, string>();
  const rows = Object.entries(object(root.accounts, "accounts")).map(([id, value]) => {
    if (!id.trim() || /[\x00-\x1f\x7f-\x9f]/.test(id)) return invalid(id);
    const item = object(value, id, ["provider", "dir", "label", "command", "launches", ...fields]);
    if (item.label !== undefined && !agentName.validLabel(item.label)) return invalid(id + ".label");
    const label = item.label === undefined ? undefined : accountLabel.parse(item.label);
    const unnamed = item.dir === "" && item.label === undefined;
    const name = unnamed ? "" : (label?.text ?? id);
    if (!unnamed && !accounts.valid(name)) return invalid(id + ".label");
    const provider = Provider.parse(item.provider);
    if (!provider) return invalid(name + ".provider");
    if (typeof item.dir !== "string" || (item.dir !== "" && !isAbsolute(item.dir)) || item.dir.includes("\0"))
      return invalid(name + ".dir");
    const dir = accounts.normalize(provider, item.dir),
      key = item.dir ? provider + "\0" + dir : provider;
    if (!item.dir) implicit.add(id);
    else if (!dir) explicit.set(provider, item.dir);
    if (dirs.has(key)) return invalid("duplicate directory " + item.dir);
    dirs.add(key);
    if (
      dir &&
      !adapter(provider).accounts.signin &&
      (item.launches !== undefined || item.command !== undefined || fields.some(f => f in item))
    )
      return invalid(name + ".provider");
    const inherited = settings(item, name, provider);
    const account: Account = { key: id, name, provider, dir, options: inherited };
    if (typeof item.label === "string") account.markdown = item.label;
    if (item.command !== undefined) {
      if (
        !Array.isArray(item.command) ||
        !item.command.length ||
        !item.command.every(s => typeof s === "string" && !s.includes("\0")) ||
        !item.command[0]
      )
        return invalid(name + ".command");
      const [bin] = item.command as string[];
      if (bin.includes("/") && !isAbsolute(bin))
        return invalid(name + ".command requires an absolute path or a program on PATH");
      account.command = item.command as string[];
    }
    if (item.launches !== undefined) {
      const { default: own = {}, ...alternatives } = object(item.launches, name + ".launches");
      const entries = Object.entries(alternatives);
      if (own !== null) entries.unshift(["default", own]);
      account.launches = entries.map(([key, raw]): Launch => {
        const field = id + ".launches." + key;
        if (!agentName.valid(key) || key === name) return invalid(field);
        const primary = key === "default";
        const item = object(raw, field, primary ? [...fields] : ["label", ...fields]);
        const options = { ...inherited, ...settings(item, field, provider) };
        const launch = { id: launchId(provider, id, key), options };
        if (primary) {
          account.options = options;
          return { ...launch, primary: true, name };
        }
        if (item.label === undefined) return invalid(field + ".label is required");
        if (!agentName.validLabel(item.label) || !agentName.valid(accountLabel.parse(item.label).text))
          return invalid(field + ".label");
        return { ...launch, primary: false, name: key, label: item.label };
      });
    }
    return account;
  });
  // A provider home can temporarily point at a named account. Keep both definitions
  // on disk, but use that folder's own settings while it is active.
  if (mode === "stored") {
    for (const row of rows) {
      if (row.dir || implicit.has(row.key) || !dirs.has(row.provider)) continue;
      row.dir = accounts.canonical(explicit.get(row.provider)!);
    }
    return rows;
  }
  return rows.filter(a => !implicit.has(a.key) || !explicit.has(a.provider));
}
export const list = () => files.read().rows;
export const readonlyOwner = () => files.readonlyOwner();
export const unlock = () => files.unlock();
export function refresh(input: string | null, readonly: string | null = null) {
  if (input === null) {
    if (readonly !== null) throw Error("Usage");
    files.read(true);
    return;
  }
  const document = imported(input);
  decode(document);
  return files.replaceInventory(document as Document, readonly);
}
export function find(provider: Provider, dir: string) {
  return list().find(a => a.provider === provider && a.dir === dir);
}
function seenEntry(state: files.State, provider: Provider, dir: string): files.SeenModels | undefined {
  return state.seen_models?.find(e => e.provider === provider && e.account === dir);
}
export function seenModels(state: files.State, provider: Provider, account: string): modelUpgrade.Observed[] {
  const dir = accounts.normalize(provider, account);
  return (seenEntry(state, provider, dir)?.models ?? []).map(id => ({ id }));
}
function matchPin(pin: files.PinnedModel, provider: Provider, dir: string, launch?: string): boolean {
  return pin.provider === provider && pin.account === dir && pin.launch === launch;
}
export function isPinned(state: files.State, provider: Provider, account: string, launch?: string): boolean {
  const dir = accounts.normalize(provider, account);
  const key = launch === "default" ? undefined : launch;
  return state.pinned_models?.some(pin => matchPin(pin, provider, dir, key)) === true;
}
export function setPinned(
  state: files.State,
  provider: Provider,
  account: string,
  pinned: boolean,
  launch?: string,
): void {
  const dir = accounts.normalize(provider, account);
  const key = launch === "default" ? undefined : launch;
  const next = (state.pinned_models ?? []).filter(pin => !matchPin(pin, provider, dir, key));
  if (pinned) next.push({ provider, account: dir, ...(key !== undefined ? { launch: key } : {}) });
  if (next.length) state.pinned_models = next;
  else delete state.pinned_models;
}
export function clearAccountModelState(state: files.State, provider: Provider, account: string): void {
  const dir = accounts.normalize(provider, account);
  if (state.pinned_models?.length) {
    const nextPins = state.pinned_models.filter(pin => pin.provider !== provider || pin.account !== dir);
    if (nextPins.length) state.pinned_models = nextPins;
    else delete state.pinned_models;
  }
  if (state.seen_models?.length) {
    const nextSeen = state.seen_models.filter(entry => entry.provider !== provider || entry.account !== dir);
    if (nextSeen.length) state.seen_models = nextSeen;
    else delete state.seen_models;
  }
}
export function renamePinnedLaunch(
  state: files.State,
  provider: Provider,
  account: string,
  from: string,
  to: string,
): void {
  if (from === to || !isPinned(state, provider, account, from)) return;
  setPinned(state, provider, account, false, from);
  setPinned(state, provider, account, true, to);
}
export function isNonFrontier(
  state: files.State,
  provider: Provider,
  account: string,
  chosen: string | undefined,
  previous?: string | readonly (string | undefined)[],
): boolean {
  if (!chosen) return false;
  if (modelUpgrade.upgraded(chosen, seenModels(state, provider, account)) !== null) return true;
  const prior = typeof previous === "string" ? [previous] : (previous ?? []);
  const observed = prior.filter((id): id is string => Boolean(id)).map(id => ({ id }));
  return observed.length > 0 && modelUpgrade.upgraded(chosen, observed) !== null;
}
function defaultOverridesModel(definition: Definition | undefined): boolean {
  return Boolean(definition?.launches?.default && Object.hasOwn(definition.launches.default, "model"));
}
function upgradesDefinition(
  definition: Definition,
  state: files.State,
  observed: readonly modelUpgrade.Observed[],
): boolean {
  let changed = false;
  const dir = directory(definition);
  const accountPinned = isPinned(state, definition.provider, dir);
  const skipBaseModel = accountPinned && !defaultOverridesModel(definition);
  if (!skipBaseModel && typeof definition.model === "string") {
    const next = modelUpgrade.upgraded(definition.model, observed);
    if (next) {
      definition.model = next;
      changed = true;
    }
  }
  if (definition.launches) {
    for (const [name, launch] of Object.entries(definition.launches)) {
      if (!launch || typeof launch.model !== "string") continue;
      if (name === "default" ? accountPinned : isPinned(state, definition.provider, dir, name)) continue;
      const next = modelUpgrade.upgraded(launch.model, observed);
      if (next) {
        launch.model = next;
        changed = true;
      }
    }
  }
  return changed;
}
function hasUpgrade(
  provider: Provider,
  dir: string,
  state: files.State,
  definition: Definition | undefined,
  observed: readonly modelUpgrade.Observed[],
): boolean {
  const accountPinned = isPinned(state, provider, dir);
  if (definition) {
    const skipBaseModel = accountPinned && !defaultOverridesModel(definition);
    if (!skipBaseModel && typeof definition.model === "string" && modelUpgrade.upgraded(definition.model, observed))
      return true;
    if (definition.launches) {
      for (const [name, item] of Object.entries(definition.launches)) {
        if (!item || typeof item.model !== "string") continue;
        if (name === "default" ? accountPinned : isPinned(state, provider, dir, name)) continue;
        if (modelUpgrade.upgraded(item.model, observed)) return true;
      }
    }
  }
  return false;
}
const checkedObserved = new WeakMap<object, Set<string>>();

/** Upgrades any unpinned older model for `(provider, account)` in the inventory when a newer version is observed. */
export function observeModels(
  provider: Provider,
  account: string,
  observed: readonly modelUpgrade.Observed[],
): boolean {
  if (!observed.length) return false;
  const current = files.read();
  if (current.state.readonly) return false;
  const dir = accounts.normalize(provider, account);
  const memoKey = `${provider}\0${dir}\0${observed.map(o => `${o.id}:${o.ready === false ? "0" : "1"}`).join("\0")}`;
  const seen = checkedObserved.get(current);
  if (seen?.has(memoKey)) return false;
  const markChecked = () => {
    let bucket = checkedObserved.get(current);
    if (!bucket) checkedObserved.set(current, (bucket = new Set()));
    if (bucket.size > 512) bucket.clear();
    bucket.add(memoKey);
  };

  const row = current.rows.find(a => a.provider === provider && a.dir === dir);
  const target = row ? current.inventory.accounts[row.key] : undefined;
  const existingSeen = seenEntry(current.state, provider, dir);
  const trackSeen = !dir || (!current.state.forgotten.includes(dir) && Boolean(row || accounts.find(provider, dir)));
  const canAddSeen = Boolean(existingSeen || (current.state.seen_models?.length ?? 0) < 64);
  const seenChanged = trackSeen && canAddSeen ? modelUpgrade.mergeObserved(existingSeen?.models ?? [], observed) : null;
  const upgradeNeeded = hasUpgrade(provider, dir, current.state, target, observed);
  if (!seenChanged && !upgradeNeeded) {
    markChecked();
    return false;
  }
  try {
    const changed = files.update(
      pair => {
        if (pair.state.readonly) return false;
        const def = accounts.registration(pair.inventory, provider, dir)?.[1];
        const entrySeen = seenEntry(pair.state, provider, dir);
        const shouldTrackSeen =
          !dir || (!pair.state.forgotten.includes(dir) && Boolean(def || accounts.find(provider, dir)));
        if (shouldTrackSeen && (entrySeen || (pair.state.seen_models?.length ?? 0) < 64)) {
          const nextSeen = modelUpgrade.mergeObserved(entrySeen?.models ?? [], observed);
          if (nextSeen) {
            if (nextSeen.length) {
              if (entrySeen) entrySeen.models = nextSeen;
              else (pair.state.seen_models ??= []).push({ provider, account: dir, models: nextSeen });
            } else if (pair.state.seen_models) {
              const remaining = pair.state.seen_models.filter(e => e !== entrySeen);
              if (remaining.length) pair.state.seen_models = remaining;
              else delete pair.state.seen_models;
            }
          }
        }
        return def ? upgradesDefinition(def, pair.state, observed) : false;
      },
      false,
      true,
    );
    if (!changed) markChecked();
    return changed;
  } catch {
    return false;
  }
}
