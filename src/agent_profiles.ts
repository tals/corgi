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
    if (
      !a.launches ||
      pair.state.forgotten.includes(a.dir) ||
      pair.state.removed.some(r => r.provider === a.provider && r.inventory === a.key)
    )
      continue;
    const base =
      pair.state.launch.find(l => l.provider === a.provider && l.account === a.dir)?.options ?? options.empty();
    for (const launch of a.launches) {
      if (launch.primary) continue;
      rows.push({
        id: pair.state.preset_ids?.[launch.id] ?? launch.id,
        provider: a.provider,
        account: a.dir,
        name: names === "label" ? accountLabel.parse(launch.label).text : launch.name,
        options: inventory.effective(base, launch.options),
        yolo: launch.options.yolo ?? false,
      });
    }
  }
  return rows;
}
export function projection(pair: files.Files) {
  return rows(pair, "label");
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
function accountFor(pair: files.Files, provider: Provider, account: string) {
  const existing = Object.entries(pair.inventory.accounts).find(
    ([, a]) => a.provider === provider && inventory.directory(a) === account,
  );
  if (existing) return existing;
  const key = provider + "/default";
  const label = account
    ? accounts.folder(provider, account).split("/").at(-1)!
    : pair.state.defaults[provider] || adapter(provider).label;
  const wanted = account ? label : key;
  files.put(pair, wanted, { provider, dir: accounts.directory(provider, account), label: accountLabel.literal(label) });
  return Object.entries(pair.inventory.accounts).find(
    ([, a]) => a.provider === provider && inventory.directory(a) === account,
  )!;
}

/** Keep old profile row IDs and workspace references private when the public key changes. */
function writePreset(
  pair: files.Files,
  profile: Profile,
  old?: Profile,
  migrating = false,
  sourceModel?: string,
): Profile {
  const [key, definition] = accountFor(pair, profile.provider, profile.account);
  const launches = (definition.launches ??= {});
  const taken = new Set([...Object.keys(launches), "default", accountLabel.name(key, definition.label)]);
  if (old) taken.delete(old.name);
  const source = old ? launches[old.name]?.label : undefined;
  const name = old?.name ?? (migrating ? agentName.available(profile.name, taken) : profile.name);
  if (taken.has(name)) throw Error("AgentNameInUse");
  const base =
    pair.state.launch.find(l => l.provider === profile.provider && l.account === profile.account)?.options ??
    options.empty();
  if (migrating) {
    if (definition.model === undefined && base.model) definition.model = base.model;
    if (definition.effort === undefined && base.effort) definition.effort = base.effort;
  }
  if (!migrating && (!old || profile.options.model !== old.options.model)) {
    const accountSettings = definition.launches?.default
      ? { ...definition, ...definition.launches.default }
      : definition;
    const accountModel = inventory.effective(base, accountSettings).model;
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
    ...inventory.overrides(inventory.effective(base, definition), profile.options),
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
  const [key, a] = accountFor(pair, p.provider, p.account);
  if (a.launches) delete a.launches[p.name];
  if (pair.state.preset_ids) delete pair.state.preset_ids[inventory.launchId(p.provider, key, p.name)];
  inventory.setPinned(pair.state, p.provider, p.account, false, p.name);
}

/** Replay edits made by a release that stored presets in agents.json. */
export function migrate(pair: files.Files, oldRows: Profile[], newRows: Profile[]) {
  const current = new Map(rows(pair).map(p => [p.id, p]));
  const old = new Map(oldRows.map(p => [p.id, p]));
  const next = new Set(newRows.map(p => p.id));
  for (const p of oldRows) if (!next.has(p.id) && current.has(p.id)) removePreset(pair, current.get(p.id)!);
  for (const p of newRows) {
    if (JSON.stringify(old.get(p.id)) === JSON.stringify(p)) continue;
    let prior = current.get(p.id);
    if (prior && (prior.provider !== p.provider || prior.account !== p.account)) {
      removePreset(pair, prior);
      prior = undefined;
    }
    writePreset(pair, p, prior, true);
  }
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
