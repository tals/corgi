//! Saved launch configurations share an account, but own their name and options.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Provider, adapter } from "./providers";
import * as inventory from "./account_inventory";
import * as accounts from "./accounts";
import * as options from "./agent_options";
import * as os from "./os";
import * as agentName from "./agent_name";
import { Row, inventoryProfile } from "./launch/row";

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
function local(): Profile[] {
  try {
    return parse(JSON.parse(readFileSync(path(), "utf8")));
  } catch {
    return [];
  }
}
export function list(): Profile[] {
  const rows = local();
  for (const a of inventory.list()) {
    if (!a.launches || accounts.forgotten(a.dir)) continue;
    const base = accounts.privateLaunchOptions(a.provider, a.dir);
    for (const launch of a.launches)
      rows.push({
        id: launch.id,
        provider: a.provider,
        account: a.dir,
        name: launch.name,
        options: { ...base, ...launch.options },
        yolo: false,
      });
  }
  return rows;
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
function parse(raw: unknown): Profile[] {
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
export function save(profile: Omit<Profile, "id"> & { id?: string }): Profile {
  if (profile.id && inventoryProfile(profile.id)) throw Error("EditAccountInventory");
  const settings = options.read(profile.options);
  agentName.check(profile.name);
  if (!settings || (profile.id && !validId(profile.id))) throw Error("InvalidAgentOptions");
  if (settings.env.some(([key]) => key === adapter(profile.provider).accounts.env))
    throw Error("AccountEnvironmentOverride");
  if (profile.account && !accounts.find(profile.provider, profile.account)) throw Error("AccountNotFound");
  const value: Profile = {
    id: profile.id ?? randomUUID(),
    provider: profile.provider,
    account: profile.account,
    name: profile.name.trim(),
    options: settings,
    yolo: profile.yolo,
  };
  const all = local(),
    index = all.findIndex(p => p.id === value.id);
  if (index >= 0) all[index] = value;
  else all.push(value);
  os.atomicWrite(path(), JSON.stringify(all, null, 2) + "\n", 0o600, false);
  return value;
}
export function remove(id: string): void {
  if (inventoryProfile(id)) throw Error("EditAccountInventory");
  os.atomicWrite(
    path(),
    JSON.stringify(
      local().filter(p => p.id !== id),
      null,
      2,
    ) + "\n",
    0o600,
    false,
  );
}

/** Accounts must outlive every saved configuration that references them. */
export function assertAccountUnused(provider: Provider, account: string): void {
  if (local().some(p => p.provider === provider && p.account === account)) throw Error("AccountHasProfiles");
}
