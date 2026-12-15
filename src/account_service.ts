//! Account mutations belong to the daemon that owns their files and processes.
import * as accountLock from "./account_lock";
import * as accountFiles from "./account_files";
import * as accounts from "./accounts";
import * as inventory from "./account_inventory";
import * as profiles from "./agent_profiles";
import * as signin from "./signin";
import * as launcherConfig from "./launcher_config";
import type * as launcherData from "./launcher_data";
import type { Runtime } from "./runtime";
import type { Provider } from "./providers";
import { Row } from "./launch/row";

export async function data(r: Runtime): Promise<launcherData.Wire> {
  const labels: Record<string, string> = {};
  const rows = launcherConfig.catalog(r).flatMap(a => {
    if (!a.provider) return [];
    if (Row.profile(a.row)) {
      if (a.markdown !== undefined) labels[a.row] = a.markdown;
      return [];
    }
    const provider = a.provider,
      entry = accounts.inventoryAccount(provider, a.account);
    if (entry?.markdown) labels[a.row] = entry.markdown;
    return [
      accounts.identity(provider, a.account).then(login => ({
        row: a.row,
        folder: accounts.folder(provider, a.account),
        suggest: accounts.suggest(provider, login, a.account),
        options: a.options,
        ...(inventory.hidesDefault(entry) ? { launches: true } : {}),
        ...(entry?.options.yolo !== undefined ? { yolo: a.yolo } : {}),
        ...(entry?.command ? { wrapped: true } : {}),
        ...(a.model_name ? { model_name: a.model_name } : {}),
      })),
    ];
  });
  const readonly = inventory.readonlyOwner();
  return {
    accounts: await Promise.all(rows),
    ...(Object.keys(labels).length ? { labels } : {}),
    ...(readonly ? { readonly } : {}),
    removed: accounts.removed().map(a => ({ provider: a.provider, account: a.dir, name: a.name })),
  };
}
function show(r: Runtime, provider: Provider, account: string): void {
  const row = Row.of(provider, account);
  r.account_hidden = r.account_hidden.filter(a => a !== account);
  for (const ws of r.workspaces.items) ws.launcher_hidden = ws.launcher_hidden.filter(a => a !== row);
  r.changed();
}
export function restore(r: Runtime, provider: Provider, account: string): accounts.Known {
  accountLock.check(provider, account);
  const a = accounts.restore(provider, account);
  show(r, provider, a.dir);
  return a;
}
export async function remove(r: Runtime, provider: Provider, account: string): Promise<boolean> {
  const release = accountLock.take(provider, account);
  try {
    accountFiles.assertWritable();
    const known = accounts.find(provider, account);
    if (!known) throw Error("AccountNotFound");
    profiles.assertAccountUnused(provider, account);
    if (r.panes.some(p => p.agent().provider === provider && p.account() === account)) throw Error("AccountInUse");
    if (r.sessions.some(s => s.provider === provider && s.account === account)) throw Error("AccountInUse");
    if (accounts.owns(known)) await signin.signOut(known);
    const deleted = await accounts.remove(known);
    show(r, provider, account);
    return deleted;
  } finally {
    release();
  }
}
