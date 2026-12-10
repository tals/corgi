//! The single machine-local account inventory installed by `corgi account refresh`.
import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { Provider, adapter } from "./providers";
import * as accounts from "./accounts";
import * as agentName from "./agent_name";
import * as accountLabel from "./account_label";
import * as agentOptions from "./agent_options";
import * as files from "./account_files";

type Settings = Pick<agentOptions.Options, "model" | "effort">;
export type Launch = { name: string; id: string; options: Settings; primary: boolean };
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
  launches?: Record<string, Settings | null>;
};
export type Document = { accounts: Record<string, Definition> };
export function setLabel(key: string, definition: Definition, name: string) {
  const before = accountLabel.name(key, definition.label);
  if (before === name) return;
  const launches = definition.launches;
  if (launches && Object.hasOwn(launches, name)) {
    // The default follows the account name. Keep a colliding alternative under a free name.
    const taken = new Set(Object.keys(launches));
    const alternative = agentName.available(name, taken);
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
export function parse(input: string): Account[] {
  return decode(JSON.parse(input));
}
function settings(item: Record<string, unknown>, field: string): Settings {
  const options = agentOptions.read({ ...item, ...agentOptions.empty() });
  if (!options || item.model === "") return invalid(field);
  return { ...(options.model && { model: options.model }), ...(options.effort && { effort: options.effort }) };
}
export function decode(value: unknown): Account[] {
  const root = object(value, "document", ["accounts"]);
  const dirs = new Set<string>();
  return Object.entries(object(root.accounts, "accounts")).map(([id, value]) => {
    if (!id.trim() || /[\x00-\x1f\x7f-\x9f]/.test(id)) return invalid(id);
    const item = object(value, id, ["provider", "dir", "label", "command", "model", "effort", "launches"]);
    if (item.label !== undefined && !agentName.validLabel(item.label)) return invalid(id + ".label");
    const label = item.label === undefined ? undefined : accountLabel.parse(item.label);
    const name = label?.text ?? id;
    if (!accounts.valid(name)) return invalid(id + ".label");
    const provider = Provider.parse(item.provider);
    // Some providers can identify a running account but have no guided sign-in.
    if (
      !provider ||
      (!adapter(provider).accounts.signin &&
        (item.launches !== undefined ||
          item.command !== undefined ||
          item.model !== undefined ||
          item.effort !== undefined))
    )
      return invalid(name + ".provider");
    if (typeof item.dir !== "string" || !isAbsolute(item.dir) || item.dir.includes("\0")) return invalid(name + ".dir");
    const dir = accounts.normalize(provider, item.dir),
      key = provider + "\0" + dir;
    if (dirs.has(key)) return invalid("duplicate directory " + item.dir);
    dirs.add(key);
    const inherited = settings(item, name);
    const account: Account = { key: id, name, provider, dir, options: inherited };
    if (typeof item.label === "string" && label?.runs.some(run => run.marks.length)) account.markdown = item.label;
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
      account.launches = entries.map(([label, raw]) => {
        if (!agentName.valid(label) || label === name) return invalid(name + ".launches." + label);
        const primary = label === "default";
        const field = name + "/" + label;
        const options = { ...inherited, ...settings(object(raw, field, ["model", "effort"]), field) };
        if (primary) account.options = options;
        const launchId =
          "inventory-" +
          createHash("sha256")
            .update(JSON.stringify([provider, id, label]))
            .digest("hex")
            .slice(0, 32);
        return { id: launchId, name: primary ? name : label, options, primary };
      });
    }
    return account;
  });
}
export const list = () => files.read().rows;
export function refresh(input: string | null) {
  if (input === null) files.read(true);
  else {
    const document = JSON.parse(input);
    decode(document);
    files.update(pair => {
      pair.inventory = document;
    }, true);
  }
}
export function find(provider: Provider, dir: string) {
  return list().find(a => a.provider === provider && a.dir === dir);
}
