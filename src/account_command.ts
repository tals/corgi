//! `corgi account`: lists the provider accounts Corgi knows, adds one,
//! signs in to one, renames one, and removes one.
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isatty } from "node:tty";
import { Provider, adapter } from "./providers";
import * as agentName from "./agent_name";
import * as accounts from "./accounts";
import * as accountFiles from "./account_files";
import * as build_id from "./build_id";
import * as updates from "./updates";
import * as inventory from "./account_inventory";
import * as os from "./os";
import { Client } from "./rpc_http";
import * as agentProfiles from "./agent_profiles";
import * as integration from "./integration";
import * as signin from "./signin";
import * as errors from "./errors";
import * as cli from "./cli";
import * as i18n from "./i18n";

const managed = Provider.all.filter(p => adapter(p).accounts.signin !== null);
export const help = `Usage: corgi account COMMAND

  refresh [-i FILE|- [--readonly NAME]]
                                reload the inventory; replace it from FILE or stdin with -i;
                                --readonly NAME disables Corgi writes while NAME manages it
  list                          the accounts Corgi knows and who signed in
  add [PROVIDER] [NAME]         make a new account and sign in to it; it's
                                named from the login unless you name it
  add PROVIDER NAME --dir DIR   use an account folder you already have
  login NAME                    sign in to an account again
  rename NAME NEW               call an account something else; NAME can be
                                default, or claude/default, for the default
  remove NAME                   remove an account: one Corgi made is signed
                                out and deleted, another forgotten

PROVIDER is ${managed.join(" or ")}. Name an account claude/work when two
providers both have one called work. Signing in runs the agent's own sign-in
in the account's folder; agents then start there from the launcher, or with
${managed.map(p => adapter(p).accounts.env).join(" or ")} set.
`;
export function localizedHelp(): string {
  const list = new Intl.ListFormat(i18n.language(), { type: "disjunction" }),
    providers = list.format(managed),
    variables = list.format(managed.map(p => adapter(p).accounts.env));
  return i18n.t`Usage: corgi account COMMAND

  refresh [-i FILE|- [--readonly NAME]]
                                reload the inventory; replace it from FILE or stdin with -i;
                                --readonly NAME disables Corgi writes while NAME manages it
  list                          the accounts Corgi knows and who signed in
  add [PROVIDER] [NAME]         make a new account and sign in to it; it's
                                named from the login unless you name it
  add PROVIDER NAME --dir DIR   use an account folder you already have
  login NAME                    sign in to an account again
  rename NAME NEW               call an account something else; NAME can be
                                default, or claude/default, for the default
  remove NAME                   remove an account: one Corgi made is signed
                                out and deleted, another forgotten

PROVIDER is ${providers}. Name an account claude/work when two
providers both have one called work. Signing in runs the agent's own sign-in
in the account's folder; agents then start there from the launcher, or with
${variables} set.
`;
}
/** `path` from `~` when it is under HOME, as typed or with links resolved. */
const tilde = (path: string) => {
  const home = process.env.HOME ?? homedir();
  let real = home;
  try {
    real = realpathSync(home);
  } catch {}
  for (const root of [home, real])
    if (path === root || path.startsWith(root + "/")) return "~" + path.slice(root.length);
  return path;
};
/** Says who signed in to a folder the user added, and whether Corgi's hooks
 * there wait on the user, as Codex's do until they're trusted. */
async function signedIn(account: accounts.Known) {
  const who = (await accounts.identity(account.provider, account.dir))?.email,
    name = `${adapter(account.provider).label} · ${account.name}`;
  process.stdout.write(
    who
      ? `${name} signed in as ${who}. Start it from the launcher.\n`
      : `${name} isn't signed in; \`corgi account login ${account.name}\` signs in.\n`,
  );
  if ((await adapter(account.provider).integration.status(account.dir)).some(step => step.todo))
    process.stdout.write(`Its hooks need you once: \`corgi integration status --account ${account.name}\` says how.\n`);
  return who !== undefined;
}
async function list() {
  const rows = await Promise.all(
    Provider.all
      .flatMap(provider => [
        {
          provider,
          account: "",
          name: accounts.defaultName(provider) || "default",
          managed: false,
          named: accounts.defaultName(provider).length > 0,
        },
        ...accounts
          .known()
          .filter(a => a.provider === provider)
          .map(a => ({ provider, account: a.dir, name: a.name, managed: a.managed, named: false })),
      ])
      .map(async r => ({
        label: adapter(r.provider).label,
        name: r.name,
        who: (await accounts.identity(r.provider, r.account))?.email ?? null,
        dir: tilde(accounts.directory(r.provider, r.account)),
        managed: r.managed,
        named: r.named,
      })),
  );
  const width = (pick: (r: (typeof rows)[number]) => string) => Math.max(...rows.map(r => pick(r).length)),
    labels = width(r => r.label),
    names = width(r => r.name),
    whos = width(r => r.who ?? "not signed in");
  for (const r of rows)
    process.stdout.write(
      `${r.label.padEnd(labels)}  ${r.name.padEnd(names)}  ${(r.who ?? "not signed in").padEnd(whos)}  ${r.dir}${r.managed ? "  (made by Corgi)" : r.named ? "  (default)" : ""}\n`,
    );
}
/** The provider whose default account `spelled` names: `default`,
 * `claude/default`, or the name it was given. */
function defaultOf(spelled: string): Provider | null {
  const matches = Provider.all.filter(
    p =>
      accounts.matchesName(spelled, p, "default") ||
      (accounts.defaultName(p) && accounts.matchesName(spelled, p, accounts.defaultName(p))),
  );
  if (matches.length > 1) throw Error("AmbiguousAccount");
  return matches[0] ?? null;
}
function found(spelled: string | undefined) {
  if (!spelled) throw Error("Usage");
  const account = accounts.named(spelled);
  if (!account) throw Error("UnknownAccount");
  return account;
}
/** The guided sign-in needs a terminal to draw in. */
function terminal() {
  if (!isatty(0) || !isatty(1)) throw Error("NotATerminal");
}
function parseRefresh(rest: string[]): { file: string | null; readonly: string | null } {
  let file: string | null = null,
    readonly: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "-i") {
      if (file !== null || i + 1 >= rest.length) throw Error("Usage");
      file = rest[++i];
    } else if (arg === "--readonly") {
      if (readonly !== null || i + 1 >= rest.length) throw Error("Usage");
      readonly = rest[++i];
    } else if (arg.startsWith("--readonly=")) {
      if (readonly !== null) throw Error("Usage");
      readonly = arg.slice("--readonly=".length);
    } else {
      throw Error("Usage");
    }
  }
  if (readonly !== null && (file === null || !readonly.trim() || /[\x00-\x1f\x7f-\x9f]/.test(readonly)))
    throw Error("Usage");
  return { file, readonly: readonly ? readonly.trim() : null };
}
/** Standalone writers can arrive while the previous release still owns the file.
 * Wait before starting the command, so an edit or sign-out runs only once. */
async function waitForAccounts() {
  const until = performance.now() + 3000;
  for (;;) {
    try {
      return accountFiles.activate();
    } catch (error) {
      if (!errors.is(error, "UpdateInProgress") || performance.now() >= until) throw error;
      await Bun.sleep(100);
    }
  }
}
async function run(args: string[]): Promise<number> {
  if (args[0] === "refresh") {
    const { file, readonly } = parseRefresh(args.slice(1)),
      input = file === null ? null : readFileSync(file === "-" ? 0 : file, "utf8");
    let written;
    try {
      const client = new Client(os.socketPath());
      if (readonly !== null) {
        const hello = await client.call("hello");
        if (!Array.isArray(hello.capabilities) || !hello.capabilities.includes("account.unlock"))
          throw Error("ReadOnlyUnsupported");
      }
      ({ written } = await client.call("account.refresh", { input, readonly }));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
      written = inventory.refresh(input, readonly);
    }
    if (written) process.stderr.write(`Wrote ${written.path}\n${written.contents}`);
    return 0;
  }
  const [op, ...rest] = args,
    at = rest.indexOf("--dir"),
    dir = at >= 0 ? rest.splice(at, 2)[1] : null;
  if (at >= 0 && !dir) throw Error("Usage");
  switch (op) {
    case undefined:
    case "list":
      if (rest.length) throw Error("Usage");
      await list();
      return 0;
    case "add": {
      if (rest.length > 2) throw Error("Usage");
      const provider = rest[0] === undefined ? null : Provider.parse(rest[0]);
      if (rest[0] !== undefined && !provider) throw Error("Usage");
      if (provider && !adapter(provider).accounts.signin) throw Error("AccountManagementUnsupported");
      await waitForAccounts();
      if (dir === null) {
        using guard = await updates.holdActivation(build_id.self());
        accountFiles.assertWritable();
        if (provider && rest[1] !== undefined) accounts.unused(provider, rest[1]);
        terminal();
        return await signin.add(provider, rest[1] ?? null);
      }
      if (!provider || rest.length < 2) throw Error("Usage");
      const account = accounts.add(provider, rest[1], dir);
      await integration.prepare(provider, account.dir);
      return (await signedIn(account)) ? 0 : 1;
    }
    case "login": {
      if (rest.length !== 1) throw Error("Usage");
      const account = found(rest[0]);
      terminal();
      await integration.prepare(account.provider, account.dir);
      return signin.login(account);
    }
    case "rename": {
      if (rest.length !== 2) throw Error("Usage");
      await waitForAccounts();
      const provider = defaultOf(rest[0]),
        account = accounts.named(rest[0]);
      if (provider && account) throw Error("AmbiguousAccount");
      if (provider) {
        accounts.renameDefault(provider, rest[1]);
        process.stdout.write(
          rest[1]
            ? `${adapter(provider).label}'s default account is ${rest[1]} now.\n`
            : `${adapter(provider).label}'s default account goes by its name again.\n`,
        );
        return 0;
      }
      if (!account) throw Error("UnknownAccount");
      accounts.rename(account, rest[1]);
      process.stdout.write(`Renamed ${account.name} to ${rest[1]}.\n`);
      return 0;
    }
    case "remove": {
      if (rest.length !== 1) throw Error("Usage");
      await waitForAccounts();
      const account = found(rest[0]);
      using guard = account.managed ? await updates.holdActivation(build_id.self()) : undefined;
      accountFiles.assertWritable();
      agentProfiles.assertAccountUnused(account.provider, account.dir);
      if (accounts.owns(account)) await signin.signOut(account);
      const removed = await accounts.remove(account);
      process.stdout.write(
        removed
          ? `Signed out of ${account.name} and deleted its folder.\n`
          : `Forgot ${account.name}; its folder stays at ${tilde(account.dir)}.\n`,
      );
      return 0;
    }
    default:
      throw Error("Usage");
  }
}
const messages: Record<string, string> = {
  get InventoryReadOnly() {
    const owner = inventory.readonlyOwner();
    return owner
      ? `accounts are managed by ${owner}; override in Manage agents or re-import without --readonly`
      : "accounts are read-only while managed externally";
  },
  InvalidReadonlyOwner: "invalid --readonly manager name",
  ReadOnlyUnsupported: "the running daemon doesn't support --readonly yet; run `corgi reload` and try again",
  AccountInUse: "an account change is already in progress; try again",
  UpdateInProgress: "waiting for the previous Corgi release to finish using accounts.json. Try again shortly",
  AccountHasProfiles: "delete this account’s cloned configurations first",
  get InvalidAccountName() {
    return agentName.accountMessage();
  },
  get InvalidAgentName() {
    return agentName.message();
  },
  AccountExists: "there's an account by that name already",
  UnknownAccount: "no account by that name; `corgi account list` shows them",
  AmbiguousAccount: "two providers have an account by that name; say claude/NAME or codex/NAME",
  DefaultAccount: "that folder is the default account's",
  FileNotFound: "no such folder",
  NotATerminal: "signing in needs a terminal; run it in one, or add a folder you have with --dir",
  AccountManagementUnsupported: "this agent uses its existing login; manage accounts in the agent itself",
};
/** `corgi account …`: the exit status. */
export async function command(args: string[], agent = false): Promise<number> {
  if (args[0] === "help" || cli.asksHelp(["account", ...args])) {
    process.stdout.write(agent ? help : localizedHelp());
    return 0;
  }
  try {
    return await run(args);
  } catch (error) {
    const name = errors.name(error) ?? String(error);
    process.stderr.write(name === "Usage" ? (agent ? help : localizedHelp()) : `corgi: ${messages[name] ?? name}\n`);
    return name === "Usage" ? 2 : 1;
  }
}
