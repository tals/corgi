//! Saved launch configurations share an account, but own their name and options.
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Provider, adapter } from "./providers";
import * as inventory from "./account_inventory";
import * as accounts from "./accounts";
import * as options from "./agent_options";
import * as files from "./account_files";
import * as accountLabel from "./account_label";
import * as agentName from "./agent_name";
import { Row } from "./launch/row";

export type Profile = {
  id: string;
  provider: Provider;
  account: string;
  name: string;
  options: options.Options;
  model_name?: string;
  yolo: boolean;
};
export const path = () => join(dirname(accounts.path()), "agents.json");
export const validId = (id: string) => /^[a-z0-9-]{1,64}$/.test(id);
function rows(
  pair: files.Files,
  names: "key" | "label" = "key",
  entries = inventory.decode(pair.inventory),
): Profile[] {
  const rows: Profile[] = [];
  for (const a of entries) {
    if (!a.launches || accounts.suppressed(a, pair.state)) continue;
    for (const launch of a.launches) {
      if (launch.primary) continue;
      rows.push({
        id: pair.state.preset_ids?.[launch.id] ?? launch.id,
        provider: a.provider,
        account: a.dir,
        name: names === "label" ? accountLabel.parse(launch.label).text : launch.name,
        options: inventory.effective(launch.options),
        yolo: launch.options.yolo ?? false,
      });
    }
  }
  return rows;
}
export function projection(pair: files.Files) {
  return rows(pair, "label", inventory.decode(pair.inventory, "stored"));
}
export function list(): Profile[] {
  const pair = files.read();
  return rows(pair, "key", pair.rows);
}
/** The saved agents in a daemon's `launcher.catalog`, which another
 * computer's launcher lists. */
export function fromCatalog(agents: unknown): Profile[] {
  if (!Array.isArray(agents)) return [];
  return parse(
    agents.flatMap(agent => {
      const id = typeof agent?.row === "string" ? Row.profile(agent.row) : null;
      return id ? [{ ...agent, id }] : [];
    }),
  );
}
export function parse(raw: unknown): Profile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((entry): Profile[] => {
    const provider = Provider.parse(entry?.provider),
      settings = options.read(entry?.options);
    if (
      !provider ||
      !settings ||
      typeof entry.id !== "string" ||
      !validId(entry.id) ||
      seen.has(entry.id) ||
      typeof entry.account !== "string" ||
      (entry.account && !entry.account.startsWith("/")) ||
      typeof entry.name !== "string" ||
      !agentName.valid(entry.name)
    )
      return [];
    seen.add(entry.id);
    const model_name = typeof entry.model_name === "string" ? entry.model_name : "";
    return [
      {
        id: entry.id,
        provider,
        account: entry.account,
        name: entry.name,
        options: settings,
        ...(model_name ? { model_name } : {}),
        yolo: entry.yolo === true,
      },
    ];
  });
}
export const find = (id: string) => list().find(p => p.id === id) ?? null;
/** Older presets use the stored path even when the provider temporarily uses
 * that path as its home. In particular "" must stay on the implicit account. */
function presetAccount(pair: files.Files, p: Profile, stored: boolean) {
  if (stored) {
    const entry = Object.entries(pair.inventory.accounts).find(
      ([, a]) => a.provider === p.provider && (a.dir && accounts.canonical(a.dir)) === p.account,
    );
    if (entry) return entry;
  }
  return accounts.accountFor(pair, p.provider, p.account);
}
/** Keep old profile row IDs and workspace references private when the public key changes. */
function writePreset(
  pair: files.Files,
  profile: Profile,
  old?: Profile,
  migrating = false,
  sourceModel?: string,
): Profile {
  const [key, definition] = presetAccount(pair, profile, migrating);
  const launches = (definition.launches ??= {});
  const taken = new Set([...Object.keys(launches), "default", inventory.nameOf(key, definition)]);
  if (old) taken.delete(old.name);
  const source = old ? launches[old.name]?.label : undefined;
  const name = old?.name ?? (migrating ? agentName.available(profile.name, taken) : profile.name);
  if (taken.has(name)) throw Error("AgentNameInUse");
  if (!migrating && (!old || profile.options.model !== old.options.model)) {
    const accountModel = inventory.primary(definition).model;
    inventory.setPinned(
      pair.state,
      profile.provider,
      profile.account,
      inventory.isNonFrontier(
        pair.state,
        profile.provider,
        profile.account,
        profile.options.model,
        old ? old.options.model : [sourceModel, accountModel],
      ),
      name,
    );
  }
  const settings: inventory.LaunchSettings = {
    ...inventory.overrides(inventory.effective(definition), profile.options),
    label:
      source !== undefined && accountLabel.parse(source).text === profile.name
        ? source
        : accountLabel.literal(profile.name),
  };
  // Keep a pinned launch's model explicit so it stays pinned even if the account later moves to the frontier.
  if (profile.options.model && inventory.isPinned(pair.state, profile.provider, profile.account, name)) {
    settings.model = profile.options.model;
  }
  if (profile.yolo !== (definition.yolo ?? false)) settings.yolo = profile.yolo;
  Object.defineProperty(launches, name, { value: settings, writable: true, enumerable: true, configurable: true });
  const derived = inventory.launchId(profile.provider, key, name);
  if (derived !== profile.id) (pair.state.preset_ids ??= {})[derived] = profile.id;
  return { ...profile, name };
}
function removePreset(pair: files.Files, p: Profile) {
  const [key, a] = accounts.accountFor(pair, p.provider, p.account);
  if (a.launches) delete a.launches[p.name];
  if (pair.state.preset_ids) delete pair.state.preset_ids[inventory.launchId(p.provider, key, p.name)];
  inventory.setPinned(pair.state, p.provider, p.account, false, p.name);
}

/** Import the older release's independent preset rows once. */
export function migrate(pair: files.Files, legacy: Profile[]) {
  const known = new Set(projection(pair).map(p => p.id));
  for (const p of legacy) if (!known.has(p.id)) writePreset(pair, p, undefined, true);
}
export function save(profile: Omit<Profile, "id"> & { id?: string }, sourceModel?: string): Profile {
  agentName.check(profile.name);
  const clean = options.read(profile.options);
  if (!clean || (profile.id && !validId(profile.id))) throw Error("InvalidAgentOptions");
  if (clean.env.some(([key]) => key === adapter(profile.provider).accounts.env))
    throw Error("AccountEnvironmentOverride");
  return files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    if (profile.account && !accounts.find(profile.provider, profile.account)) throw Error("AccountNotFound");
    const old = profile.id ? rows(pair).find(p => p.id === profile.id) : undefined;
    if (profile.id && (!old || old.provider !== profile.provider || old.account !== profile.account))
      throw Error("UnknownAgent");
    return writePreset(
      pair,
      { ...profile, id: profile.id ?? randomUUID(), name: profile.name.trim(), options: clean },
      old,
      false,
      sourceModel,
    );
  });
}
export function remove(id: string): void {
  files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    const profile = rows(pair).find(p => p.id === id);
    if (profile) removePreset(pair, profile);
  });
}

/** Removing a Corgi-owned directory permanently deletes its presets as well. */
export function assertAccountUnused(provider: Provider, account: string): void {
  if (accounts.owns({ provider, dir: account }) && list().some(p => p.provider === provider && p.account === account))
    throw Error("AccountHasProfiles");
}
