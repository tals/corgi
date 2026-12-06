//! The single machine-local account inventory installed by `corgi account refresh`.
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { Provider, adapter } from "./providers";
import * as accounts from "./accounts";
import * as agentName from "./agent_name";
import * as agentOptions from "./agent_options";
import * as os from "./os";

export type Launch = { name: string; id: string; options: agentOptions.Options; primary: boolean };
export type Account = { name: string; provider: Provider; dir: string; command?: string[]; launches?: Launch[] };
export const path = () => join(dirname(accounts.path()), "account-inventory.json");
const empty: Account[] = [];
let cache: { file: string; stamp: string; rows: Account[] } | null = null;
const invalid = (field: string): never => {
  throw Error("Invalid account inventory: " + field);
};
function object(value: unknown, field: string, keys?: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  if (keys) for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(field + "." + key);
  return value as Record<string, unknown>;
}
export function parse(input: string): Account[] {
  const root = object(JSON.parse(input), "document", ["accounts"]);
  const dirs = new Set<string>();
  return Object.entries(object(root.accounts, "accounts")).map(([name, value]) => {
    if (!accounts.valid(name) || name === "_") return invalid(name);
    const item = object(value, name, ["provider", "dir", "command", "launches"]);
    const provider = Provider.parse(item.provider);
    if (!provider || !adapter(provider).accounts.signin) return invalid(name + ".provider");
    if (typeof item.dir !== "string" || !isAbsolute(item.dir) || item.dir.includes("\0")) return invalid(name + ".dir");
    const dir = accounts.normalize(provider, item.dir),
      key = provider + "\0" + dir;
    if (dirs.has(key)) return invalid("duplicate directory " + item.dir);
    dirs.add(key);
    const account: Account = { name, provider, dir };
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
      let hasPrimary = false;
      account.launches = Object.entries(object(item.launches, name + ".launches")).map(([label, raw]) => {
        if (!agentName.valid(label)) return invalid(name + ".launches");
        const primary = label === "_" || label === name;
        if (primary && hasPrimary) return invalid(name + " has two default launches");
        hasPrimary ||= primary;
        const fields = object(raw, name + "/" + label, ["model", "effort"]);
        const options = agentOptions.read({ flags: "", env: [], ...fields });
        if (!options || fields.model === "") return invalid(name + "/" + label);
        const id =
          "inventory-" +
          createHash("sha256")
            .update(JSON.stringify([provider, name, primary ? "_" : label]))
            .digest("hex")
            .slice(0, 32);
        return { id, name: primary ? name : label, options, primary };
      });
    }
    return account;
  });
}
function stamp(file: string): string {
  const info = statSync(file, { throwIfNoEntry: false });
  return info ? [info.ino, info.size, info.mtimeMs].join(":") : "";
}
function load(strict: boolean): Account[] {
  const file = path(),
    version = stamp(file);
  if (!strict && cache?.file === file && cache.stamp === version) return cache.rows;
  try {
    const rows = version ? parse(readFileSync(file, "utf8")) : empty;
    cache = { file, stamp: version, rows };
    return rows;
  } catch (error) {
    if (strict) throw error;
    const rows = cache?.file === file ? cache.rows : empty;
    cache = { file, stamp: version, rows };
    return rows;
  }
}
let generation = 0;
export const revision = () => generation;
export const list = () => load(false);
export function refresh(input: string | null) {
  if (input === null) {
    load(true);
    generation++;
    return;
  }
  parse(input);
  os.atomicWrite(path(), input, 0o600, false);
  cache = null;
  generation++;
}
export function find(provider: Provider, dir: string) {
  return list().find(a => a.provider === provider && a.dir === dir);
}
