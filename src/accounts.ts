//! Provider accounts. An account is a provider's settings directory, which
//! a variable such as CLAUDE_CONFIG_DIR picks; "" is the one the daemon's
//! environment picks. Corgi knows the default, folders it made for accounts
//! the user added, folders the user added or ran an agent in, and the
//! accounts Omarchy keeps. TODO: find other second accounts, such as a
//! `~/.claude-work` an alias points at, without guessing from folder names.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Provider, adapter, byProvider } from "./providers";
import type { Login } from "./providers/adapter";
import * as files from "./account_files";
import * as inventory from "./account_inventory";
import type { Identity } from "./account_identity";
import * as accountIdentity from "./account_identity";
import type { Info } from "./usage/account";
import * as agentName from "./agent_name";
import * as accountLabel from "./account_label";
import * as agentOptions from "./agent_options";

/** An account Corgi knows. `managed` when Corgi made its folder. */
export type Known = { provider: Provider; dir: string; name: string; managed: boolean };
type Saved = files.State;
export const path = () => files.path();
const base = () => dirname(path());

/** A folder as typed in `cwd`, as an absolute path with links resolved. */
export function canonical(dir: string, cwd = process.cwd()) {
  const home = process.env.HOME ?? homedir();
  let full = dir.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, home).replace(/^(\$PWD|\$\{PWD\})(?=\/|$)/, cwd);
  if (!isAbsolute(full)) full = resolve(cwd, full);
  try {
    return realpathSync(full);
  } catch {
    return full;
  }
}
const defaults = new Map<Provider, string>();
/** The folder the default account uses. */
function home(provider: Provider) {
  let found = defaults.get(provider);
  if (found === undefined)
    try {
      defaults.set(provider, (found = canonical(adapter(provider).accounts.home())));
    } catch {
      found = "";
    }
  return found;
}
/** `dir`, as typed in `cwd`, as an account: "" when it is the default's folder. */
export function normalize(provider: Provider, dir: string, cwd?: string): string {
  if (!dir) return "";
  const full = canonical(dir, cwd);
  return full === home(provider) ? "" : full;
}
/** The account an environment picks, from the variables it sets in `cwd`.
 * A value spelled with other variables picks the default. */
export function of(provider: Provider, env: readonly (readonly [string, string])[], cwd?: string): string {
  const name = adapter(provider).accounts.env,
    value = env.findLast(([key]) => key === name)?.[1];
  return value === undefined || /[$`]/.test(value.replace(/^(\$HOME|\$\{HOME\}|\$PWD|\$\{PWD\})(?=\/|$)/, ""))
    ? ""
    : normalize(provider, value, cwd);
}
/** The folder `account` keeps its settings in. */
export function directory(provider: Provider, account: string) {
  return account || adapter(provider).accounts.home();
}
const descriptions = new Map<string, { at: number; value: Identity }>();
const readings = new Map<string, ReturnType<typeof accountIdentity.details>>();
/** Publish the existing reader's result for metadata consumers. No extra polling. */
export function record(provider: Provider, account: string, info: Info, login: Login | null) {
  const loginId = info.login_id ?? login?.id ?? null;
  const key = JSON.stringify([provider, loginId, account || home(provider)]);
  if (readings.size >= 512) readings.delete(readings.keys().next().value!);
  readings.set(key, accountIdentity.details(info));
  if (adapter(provider).accounts.native && loginId) {
    const native = JSON.stringify([provider, loginId, null]);
    if (readings.size >= 512) readings.delete(readings.keys().next().value!);
    readings.set(native, accountIdentity.details(info));
  }
}
/** Join a native identity to a reading for that same credential only. */
export function metadata(provider: Provider, value: Identity | null): Identity | null {
  if (!value) return null;
  const reading = readings.get(JSON.stringify([provider, value.loginId, value.directory]));
  return reading
    ? {
        ...value,
        ...reading,
        email: reading.email ?? value.email,
        type: reading.type ?? value.type,
        plan: reading.plan ?? value.plan,
      }
    : value;
}
/** The resolved profile and last observed login, without another account read. */
export function describe(provider: Provider, account: string): Identity | null {
  if (adapter(provider).accounts.native) return null;
  const dir = account || home(provider),
    id = JSON.stringify([provider, dir]),
    found = descriptions.get(id),
    now = Date.now();
  if (!dir) return null;
  if (found && now - found.at < 5000) return metadata(provider, found.value);
  const value = accountIdentity.read({
    id,
    name: (account ? label(provider, account) : defaultName(provider) || basename(dir))
      .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
      .slice(0, 160),
    directory: dir,
    loginId: found?.value.loginId ?? null,
    email: found?.value.email ?? null,
  })!;
  if (descriptions.size >= 256) descriptions.delete(descriptions.keys().next().value!);
  descriptions.set(id, { at: now, value });
  return metadata(provider, value);
}
let homes: [string, string] = ["", ""];
/** The folder `account` keeps its settings in, under `~` when it's in the
 * user's home, as they would write it. */
export function folder(provider: Provider, account: string) {
  const dir = account || home(provider) || directory(provider, ""),
    spelled = process.env.HOME ?? homedir();
  if (homes[0] !== spelled) homes = [spelled, canonical(spelled)];
  const user = homes[1];
  return dir === user || dir.startsWith(user + "/") ? "~" + dir.slice(user.length) : dir;
}
/** The variables that pick `account`; none for the default. */
export function env(provider: Provider, account: string): [string, string][] {
  return account ? [[adapter(provider).accounts.env, account]] : [];
}
/** The environment a provider's process for `account` runs with. */
export function environment(provider: Provider, account: string, from: NodeJS.ProcessEnv = process.env) {
  return account ? { ...from, [adapter(provider).accounts.env]: account } : from;
}

const load = () => files.read().state;
export function registration(doc: inventory.Document, provider: Provider, dir: string) {
  const entries = Object.entries(doc.accounts);
  return (
    entries.find(([, a]) => a.provider === provider && a.dir && inventory.directory(a) === dir) ??
    (!dir ? entries.find(([, a]) => a.provider === provider && !a.dir) : undefined)
  );
}
function register(pair: files.Files, a: Known) {
  const existing = registration(pair.inventory, a.provider, a.dir);
  if (existing) inventory.setLabel(existing[0], existing[1], a.name, pair.state);
  else files.put(pair, a.name, { provider: a.provider, dir: a.dir });
}

/** Names the CLI and the launcher can spell. */
export function valid(name: unknown): name is string {
  return agentName.valid(name) && name !== "default";
}
/** What `dir` is called when nobody named it: `.claude-work` is "work". */
function nameOf(provider: Provider, dir: string) {
  const file = basename(dir),
    prefix = adapter(provider).accounts.prefix,
    name = file.startsWith(prefix) ? file.slice(prefix.length) : file.replace(/^\.+/, "");
  return valid(name) ? name : "account";
}
/** The accounts `omarchy agent account add` made, which Corgi reads and
 * never writes: each one's folder and label. Its primary is the default. */
function omarchy(provider: Provider): { dir: string; name: string }[] {
  const e = process.env,
    state = e.XDG_STATE_HOME ?? join(e.HOME ?? homedir(), ".local", "state");
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(join(state, "omarchy", "agents", "accounts", `${provider}.json`), "utf8"));
  } catch {
    return [];
  }
  const out: { dir: string; name: string }[] = [];
  for (const a of Array.isArray(raw?.accounts) ? raw.accounts : [])
    if (a?.primary !== true && typeof a?.home === "string" && isAbsolute(a.home) && existsSync(a.home))
      out.push({ dir: a.home, name: [a.label, a.id].find(valid) ?? "account" });
  return out;
}
let found: { at: number; stamp: unknown; inventory: inventory.Account[]; accounts: Known[] } | null = null;
/** Every account Corgi knows besides the defaults, for each provider in turn. */
export function known(): Known[] {
  const value = load(),
    entries = inventory.list(),
    now = Date.now();
  if (found && found.inventory === entries && found.stamp === value && now - found.at < 5000) return found.accounts;
  const accounts: Known[] = [];
  for (const provider of Provider.all) {
    if (!adapter(provider).accounts.signin) continue;
    const name = entries.find(a => a.provider === provider && !a.dir)?.name,
      taken = new Set<string>(name ? [name] : []),
      add = (dir: string, name: string, managed: boolean) => {
        const account = normalize(provider, dir);
        if (!account || accounts.some(a => a.provider === provider && a.dir === account)) return;
        const unique = agentName.available(name, taken);
        taken.add(unique);
        accounts.push({ provider, dir: account, name: unique, managed: managed && owns({ provider, dir }, value) });
      };
    for (const a of entries) if (a.provider === provider && !suppressed(a, value)) add(a.dir, a.name, true);
    for (const a of omarchy(provider)) if (!forgotten(canonical(a.dir))) add(a.dir, a.name, false);
  }
  found = { at: now, stamp: value, inventory: entries, accounts };
  return accounts;
}
export function find(provider: Provider, account: string): Known | null {
  return account ? (known().find(a => a.provider === provider && a.dir === account) ?? null) : null;
}
/** Match a literal display name or its provider-qualified spelling. */
export function matchesName(spelled: string, provider: Provider, name: string): boolean {
  return spelled === name || spelled === `${provider}/${name}`;
}
/** The account the CLI names, rejecting collisions between names and qualifiers. */
export function named(spelled: string, provider: Provider | null = null): Known | null {
  const matches = known().filter(
    a => (!provider || a.provider === provider) && matchesName(spelled, a.provider, a.name),
  );
  if (matches.length > 1) throw Error("AmbiguousAccount");
  return matches[0] ?? null;
}
/** The account's name, "" for the default. */
export function label(provider: Provider, account: string): string {
  return account ? (find(provider, account)?.name ?? nameOf(provider, account)) : "";
}
/** Who signed in to `account`, as its provider caches that. */
export async function identity(provider: Provider, account: string): Promise<Login | null> {
  let login: Login | null = null;
  try {
    login = await adapter(provider).accounts.identity(directory(provider, account));
  } catch {}
  const profile = describe(provider, account);
  if (profile) {
    const cached = descriptions.get(profile.id)!;
    cached.value = {
      ...cached.value,
      loginId: login?.id ?? null,
      email: login?.email.includes("@") ? login.email : null,
    };
  }
  return login;
}
/** Another account of `provider` that `login` signed in to already: the
 * default or one Corgi knows. */
export async function signedInElsewhere(
  provider: Provider,
  account: string,
  login: Login,
): Promise<Known | "default" | null> {
  if (account && (await identity(provider, ""))?.id === login.id) return "default";
  for (const a of known())
    if (a.provider === provider && a.dir !== account && (await identity(provider, a.dir))?.id === login.id) return a;
  return null;
}

/** Whether the user removed `account`, which Corgi then leaves alone. */
export function forgotten(account: string): boolean {
  const value = load();
  return (
    account.length > 0 &&
    (value.forgotten.includes(account) || inventory.list().some(a => a.dir === account && suppressed(a, value)))
  );
}
export function suppressed(a: inventory.Account, saved: Saved) {
  return saved.forgotten.includes(a.dir) || saved.removed.some(r => r.provider === a.provider && r.inventory === a.key);
}
export function inventoryAccount(provider: Provider, dir: string) {
  const a = inventory.find(provider, dir);
  return a && !suppressed(a, load()) ? a : undefined;
}
/** Lists a folder an agent ran in, once someone signed in there, so its
 * hooks and history stay with Corgi after the agent is gone; not one the user
 * removed. True when it was new. */
export async function remember(provider: Provider, account: string): Promise<boolean> {
  if (
    !account ||
    files.readonlyOwner() ||
    files.seen(load(), provider, account) ||
    forgotten(account) ||
    find(provider, account) ||
    (await identity(provider, account)) === null
  )
    return false;
  try {
    return files.update(pair => {
      if (
        pair.state.readonly ||
        files.seen(pair.state, provider, account) ||
        forgotten(account) ||
        find(provider, account)
      )
        return false;
      register(pair, { provider, dir: account, name: nameOf(provider, account), managed: false });
      return true;
    });
  } catch {
    return false;
  }
}
/** Throws unless `name` can be a new name for one of `provider`'s accounts:
 * besides the one whose folder is `except`, "" for the default. */
export function unused(provider: Provider, name: string, except: string | null = null) {
  if (!valid(name)) throw Error("InvalidAccountName");
  if (
    known().some(a => a.provider === provider && a.name === name && a.dir !== except) ||
    (except !== "" && defaultName(provider) === name)
  )
    throw Error("AccountExists");
}
/** What `provider`'s default account is called; "" while it goes by its
 * agent's name. */
export function defaultName(provider: Provider): string {
  return inventoryAccount(provider, "")?.name ?? "";
}
export function defaultNames(): Record<Provider, string> {
  return byProvider(defaultName);
}
/** Evidence of setup: someone signed in to the default account
 * (`signed_in`), a named default, saved launch options, or the provider's own
 * settings for `cwd`. */
export async function configured(provider: Provider, cwd: string, signed_in: boolean): Promise<boolean> {
  if (signed_in || inventoryAccount(provider, "")) return true;
  const account = adapter(provider).accounts;
  try {
    return (await account.configured?.(account.home(), cwd)) === true;
  } catch {
    return false;
  }
}
/** Calls `provider`'s default account `name`, or nothing for "". The name
 * stays with the default, whoever signs in to it. */
export function renameDefault(provider: Provider, name: string) {
  files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    if (name) unused(provider, name, "");
    if (!name && !registration(pair.inventory, provider, "")) return;
    const [key, def] = accountFor(pair, provider, "");
    inventory.setLabel(key, def, name, pair.state);
  });
}
/** An empty directory follows the provider's default even when its home changes. */
export function accountFor(pair: files.Files, provider: Provider, account: string, name?: string) {
  const existing = registration(pair.inventory, provider, account);
  if (existing) return existing;
  const wanted = account ? (name ?? folder(provider, account).split("/").at(-1)!) : provider + "/default";
  return files.put(pair, wanted, { provider, dir: account });
}
export function launchOptions(provider: Provider, account: string): agentOptions.Options {
  return inventory.effective(inventoryAccount(provider, account)?.options);
}
export function setInventoryYolo(provider: Provider, account: string, enabled: boolean) {
  if (files.readonlyOwner() || !inventoryAccount(provider, account)) return;
  files.update(pair => {
    if (pair.state.readonly) return;
    const entry = registration(pair.inventory, provider, account)?.[1];
    if (entry) (entry.launches?.default?.yolo !== undefined ? entry.launches.default : entry).yolo = enabled;
  });
}
/** Save the account name and its launch options together. */
export function configure(
  provider: Provider,
  account: string,
  name: string,
  options: agentOptions.Options,
  yolo?: boolean,
): void {
  const clean = agentOptions.read(options);
  if (!clean) throw Error("InvalidAgentOptions");
  if (clean.env.some(([key]) => key === adapter(provider).accounts.env)) throw Error("AccountEnvironmentOverride");
  files.update(pair => {
    const { state } = pair;
    if (state.readonly) throw Error("InventoryReadOnly");
    if (account || name) unused(provider, name, account);
    if (account && !find(provider, account)) throw Error("AccountNotFound");
    const [key, def] = accountFor(pair, provider, account, name);
    const previousModel = inventory.primary(def).model;
    inventory.setLabel(key, def, name, state);
    if (clean.model !== previousModel)
      inventory.setPinned(
        state,
        provider,
        account,
        inventory.isNonFrontier(state, provider, account, clean.model, previousModel),
      );
    inventory.setOptions(def, clean, yolo);
  });
}
/** Mail hosts whose addresses are people's own, which name an account by
 * the mailbox rather than the company. */
const personal = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.co.uk",
  "hotmail.com",
  "hotmail.co.uk",
  "hotmail.fr",
  "hotmail.de",
  "live.com",
  "live.co.uk",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.co.jp",
  "yahoo.fr",
  "yahoo.de",
  "yahoo.ca",
  "yahoo.com.au",
  "ymail.com",
  "rocketmail.com",
  "aol.com",
  "aim.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "fastmail.com",
  "fastmail.fm",
  "hey.com",
  "tuta.com",
  "tuta.io",
  "tutanota.com",
  "tutanota.de",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "web.de",
  "mail.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
  "naver.com",
  "daum.net",
  "comcast.net",
  "att.net",
  "sbcglobal.net",
  "verizon.net",
  "cox.net",
  "btinternet.com",
  "orange.fr",
  "wanadoo.fr",
  "laposte.net",
  "free.fr",
]);
/** A name for the account `login` signed in to: the company of a work
 * address, the mailbox of a personal one, made unique among `provider`'s
 * accounts besides the one whose folder is `except`, "" for the default. */
export function suggest(provider: Provider, login: Login | null, except: string | null = null): string {
  const [mailbox = "", host = ""] = (login?.email ?? "").trim().toLowerCase().split("@"),
    word = personal.has(host) || !host.includes(".") ? mailbox : host.slice(0, host.indexOf(".")),
    cleaned = word.replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, ""),
    base = valid(cleaned.slice(0, 28)) ? cleaned.slice(0, 28) : "account",
    taken = new Set(known().flatMap(a => (a.provider === provider && a.dir !== except ? [a.name] : [])));
  if (except !== "" && defaultName(provider)) taken.add(defaultName(provider));
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}
/** Calls `account` `name` from now on; its folder stays where it is. */
export function rename(account: Known, name: string): Known {
  files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    unused(account.provider, name, account.dir);
    register(pair, { ...account, name });
  });
  return { ...account, name };
}
function unforget(value: Saved, provider: Provider, dir: string) {
  const entry = inventory.find(provider, dir);
  const matching = value.removed.filter(
    r => r.provider === provider && (r.dir === dir || (entry && r.inventory === entry.key)),
  );
  return {
    removed: value.removed.filter(r => !matching.includes(r)),
    forgotten: value.forgotten.filter(d => d !== dir && !matching.some(r => r.dir === d)),
  };
}
function list(account: Known, created?: string) {
  files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    unused(account.provider, account.name, account.dir);
    register(pair, account);
    if (created) pair.state.owners.push({ provider: account.provider, dir: account.dir, created });
    Object.assign(pair.state, unforget(pair.state, account.provider, account.dir));
  });
  return account;
}
/** Lists `dir`, a folder the user has, as an account called `name`. */
export function add(provider: Provider, name: string, dir: string): Known {
  files.assertWritable();
  if (!adapter(provider).accounts.signin) throw Error("AccountManagementUnsupported");
  unused(provider, name);
  const folder = canonical(dir);
  if (!existsSync(folder)) throw Error("FileNotFound");
  const account = normalize(provider, folder);
  if (!account) throw Error("DefaultAccount");
  return list({ provider, dir: account, name, managed: false });
}
/** A new account's folder while someone signs in to it. It is made in a
 * private temporary folder, and its own path only links there until the
 * sign-in works out and the folder moves in. The provider sees only that
 * path, which names Claude's login in the macOS Keychain, so the folder is
 * numbered rather than named: a name can change, and it comes from the
 * login, after the folder is made. `name` is one asked for up front. */
export type Staged = { provider: Provider; name: string | null; dir: string; temp: string };
const temporary = "corgi-account-";
/** A folder `stage` made, by what it is called and where. */
function staging(temp: string) {
  return dirname(temp) === realpathSync(tmpdir()) && basename(temp).startsWith(temporary);
}
/** Whether `dir` is a staged account's link to its folder. */
function placeholder(dir: string, temp?: string) {
  try {
    if (!lstatSync(dir).isSymbolicLink()) return false;
    const to = readlinkSync(dir);
    return temp === undefined ? staging(to) : to === temp;
  } catch {
    return false;
  }
}
/** Where Corgi makes `provider`'s accounts' folders. */
const made = (provider: Provider) => join(base(), "accounts", provider);
/** Creation is recorded by adopt, never inferred from the folder's location.
 * A replaced folder or link no longer carries that ownership. Older records
 * without a directory identity only allow forgetting the account. */
export function owns(account: Pick<Known, "provider" | "dir">, value = load()): boolean {
  const created = folderIdentity(account.dir);
  return (
    created !== null &&
    value.owners.some(a => a.provider === account.provider && a.dir === account.dir && a.created === created) &&
    dirname(account.dir) === canonical(made(account.provider)) &&
    canonical(account.dir) === account.dir
  );
}
function folderIdentity(dir: string): string | null {
  try {
    const s = lstatSync(dir, { bigint: true });
    return s.isDirectory() ? `${s.dev}:${s.ino}:${s.birthtimeNs}` : null;
  } catch {
    return null;
  }
}
/** Starts a new account: a folder that shares the default account's setup,
 * which the caller then signs in to. Its number is the first free one; a
 * cancelled sign-in's leftover link, whose folder is gone, frees its own. */
export function stage(provider: Provider, name: string | null = null): Staged {
  files.assertWritable();
  if (!adapter(provider).accounts.signin) throw Error("AccountManagementUnsupported");
  if (name !== null) unused(provider, name);
  const parent = made(provider);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  let dir = "";
  for (let n = 1; ; n++) {
    dir = join(realpathSync(parent), String(n));
    if (placeholder(dir) && !existsSync(dir)) unlinkSync(dir);
    if (!lstatOrNull(dir)) break;
  }
  const temp = mkdtempSync(join(realpathSync(tmpdir()), temporary));
  make(provider, temp);
  symlinkSync(temp, dir);
  return { provider, name, dir, temp };
}
/** Moves a staged account's folder in, once its sign-in worked out, and
 * lists it as `name`: the one asked for, or one its login suggests. */
export async function adopt(s: Staged, name?: string): Promise<Known> {
  files.assertWritable();
  name ??= s.name ?? suggest(s.provider, await identity(s.provider, s.dir));
  if (!placeholder(s.dir, s.temp) || !staging(s.temp)) throw Error("NotStaged");
  unused(s.provider, name);
  unlinkSync(s.dir);
  try {
    renameSync(s.temp, s.dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
      symlinkSync(s.temp, s.dir);
      throw error;
    }
    copy(s.temp, s.dir);
    erase(s.temp);
  }
  retarget(s.dir, s.temp);
  const created = folderIdentity(s.dir);
  if (created === null) throw Error("NotStaged");
  return list({ provider: s.provider, dir: s.dir, name, managed: true }, created);
}
/** Points links under `root` that lead into `from`, where its files were
 * before they moved, at the same place under `root`. Codex links its
 * server's current release by the folder's resolved path, the staging one. */
function retarget(root: string, from: string, dir = root) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry),
      s = lstatSync(path);
    if (s.isDirectory()) retarget(root, from, path);
    else if (s.isSymbolicLink()) {
      const to = readlinkSync(path);
      if (to !== from && !to.startsWith(from + "/")) continue;
      unlinkSync(path);
      symlinkSync(root + to.slice(from.length), path);
    }
  }
}
/** Deletes a staged account that didn't work out: its link, and the
 * temporary folder, whose own links go without what they point at. */
export function unstage(s: Staged) {
  if (placeholder(s.dir, s.temp)) unlinkSync(s.dir);
  if (staging(s.temp) && lstatOrNull(s.temp)?.isDirectory()) erase(s.temp);
}
const lstatOrNull = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};
/** Deletes `path`, never following a link. */
function erase(path: string) {
  if (!lstatSync(path).isDirectory()) return unlinkSync(path);
  for (const entry of readdirSync(path)) erase(join(path, entry));
  rmdirSync(path);
}
/** Copies `from` to `to` as it is, links as links. */
function copy(from: string, to: string) {
  const s = lstatSync(from);
  if (s.isSymbolicLink()) return symlinkSync(readlinkSync(from), to);
  if (!s.isDirectory()) return copyFileSync(from, to);
  mkdirSync(to, { mode: s.mode & 0o777 });
  for (const entry of readdirSync(from)) copy(join(from, entry), join(to, entry));
}
/** Removes an account. One whose folder Corgi made goes with its folder,
 * once its agent has signed out; another is forgotten, its folder left
 * alone, and Corgi doesn't list it again until it's added back. */
export async function remove(account: Known): Promise<boolean> {
  files.assertWritable();
  const dir = canonical(account.dir),
    owned = owns(account),
    provider = account.provider;
  if (owned) await rm(account.dir, { recursive: true });
  files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    const match = registration(pair.inventory, provider, dir);
    if (match) delete pair.inventory.accounts[match[0]];
    const state = pair.state;
    state.owners = state.owners.filter(a => a.provider !== provider || a.dir !== dir);
    state.removed = state.removed.filter(r => r.provider !== provider || r.dir !== dir);
    if (!owned) {
      if (!state.forgotten.includes(dir)) state.forgotten.push(dir);
      state.removed.push({
        provider,
        dir,
        name: account.name,
        ...(match ? { inventory: match[0], definition: match[1] } : {}),
      });
    }
    inventory.clearAccountModelState(state, provider, dir);
  });
  return owned;
}
/** The accounts the user removed whose folders are still there, which
 * Manage agents offers to add back: those Corgi recorded, then those Omarchy
 * keeps. */
let gone: { at: number; stamp: unknown; inventory: inventory.Account[]; accounts: Known[] } | null = null;
export function removed(): Known[] {
  const value = load(),
    now = Date.now();
  const entries = inventory.list();
  if (gone && gone.stamp === value && gone.inventory === entries && now - gone.at < 5000) return gone.accounts;
  const out: Known[] = [];
  for (const provider of Provider.all) {
    if (!adapter(provider).accounts.signin) continue;
    const add = (dir: string, name: string) => {
      const account = canonical(dir);
      if (
        forgotten(account) &&
        account !== home(provider) &&
        existsSync(account) &&
        !out.some(a => a.provider === provider && a.dir === account) &&
        !find(provider, account)
      )
        out.push({ provider, dir: account, name, managed: false });
    };
    for (const r of value.removed) if (r.provider === provider) add(r.dir, r.name);
    for (const a of entries) if (a.provider === provider && a.dir) add(a.dir, a.name);
    for (const a of omarchy(provider)) add(a.dir, a.name);
  }
  gone = { at: now, stamp: value, inventory: entries, accounts: out };
  return out;
}
/** Lists a removed account again, by the name it had when there's no other
 * account by that name. */
export function restore(provider: Provider, dir: string): Known {
  const restored = files.update(pair => {
    if (pair.state.readonly) throw Error("InventoryReadOnly");
    const gone = removed().find(a => a.provider === provider && a.dir === dir);
    if (!gone) throw Error("AccountNotFound");
    const entry = registration(pair.inventory, provider, dir),
      prior = pair.state.removed.find(r => r.provider === provider && r.dir === dir),
      key = entry?.[0] ?? prior?.inventory ?? gone.name,
      definition = entry?.[1] ?? prior?.definition ?? { provider, dir },
      before = accountLabel.name(key, definition.label),
      wanted = entry ? before : gone.name;
    const taken = new Set([...known().flatMap(a => (a.provider === provider ? [a.name] : [])), defaultName(provider)]);
    // Keep the restored account name distinct from its named launches.
    for (const launch of Object.keys(definition.launches ?? {})) if (launch !== "default") taken.add(launch);
    const name = agentName.available(wanted, taken);
    inventory.setLabel(key, definition, name, pair.state);
    if (!entry) files.put(pair, key, definition);
    Object.assign(pair.state, unforget(pair.state, provider, dir));
    return { ...gone, name };
  });
  return find(provider, dir) ?? restored;
}
/** Fills an account's folder with links to the setup the default account
 * shares; its login and conversations stay its own. A folder the default
 * lacks is made there first, so the account's writes land in the default's. */
function make(provider: Provider, dir: string) {
  const from = adapter(provider).accounts.home(),
    { dirs, files } = adapter(provider).accounts.shared;
  for (const entry of dirs) {
    mkdirSync(join(from, entry), { recursive: true, mode: 0o700 });
    if (!lstatOrNull(join(dir, entry))) symlinkSync(join(from, entry), join(dir, entry));
  }
  for (const entry of files)
    if (existsSync(join(from, entry)) && !lstatOrNull(join(dir, entry)))
      symlinkSync(join(from, entry), join(dir, entry));
}
/** Forgets what `known` and `home` read, after the environment changes. */
export function reset() {
  defaults.clear();
  homes = ["", ""];
  files.reset();
  descriptions.clear();
  readings.clear();
  found = null;
  gone = null;
}
