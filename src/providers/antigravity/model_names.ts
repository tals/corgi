//! Model display names learned from `agy acp` `configOptions` without hardcoded rules.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { field, str } from "../common";
import { Model } from "../model";

const Text = Model.resolve("").name.constructor as new (value: string) => Model["name"];

let loadedRoot: string | null = null;
let cache = new Map<string, string>();
/** Drops cached model names (used by pooled test viewers). */
export function clearCache(): void {
  loadedRoot = null;
  cache = new Map();
}

function stateRoot(): string | null {
  if (process.env.XDG_STATE_HOME) return join(process.env.XDG_STATE_HOME, "corgi");
  if (process.env.HOME) return join(process.env.HOME, ".local", "state", "corgi");
  return null;
}

function storePath(root: string): string {
  return join(root, "antigravity-models.json");
}

function ensureLoaded() {
  const root = stateRoot();
  if (root === loadedRoot) return;
  loadedRoot = root;
  cache = new Map();
  if (!root) return;
  try {
    const parsed = JSON.parse(readFileSync(storePath(root), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    for (const [id, name] of Object.entries(parsed))
      if (typeof id === "string" && id && typeof name === "string" && name) cache.set(id, name);
  } catch {}
}

/** Builds a model-ID → display-name table from `agy acp` `session/new`. */
export function extract(result: unknown): Record<string, string> {
  const names: Record<string, string> = {};
  const configOptions = field(result, "configOptions"),
    modelOpt = Array.isArray(configOptions) ? configOptions.find(o => str(o, "id") === "model") : null,
    effortOpt = Array.isArray(configOptions) ? configOptions.find(o => str(o, "id") === "thought_level") : null,
    levels = Array.isArray(field(effortOpt, "options"))
      ? (field(effortOpt, "options") as unknown[]).map(o => str(o, "value")).filter(Boolean)
      : [],
    options = field(modelOpt, "options");
  if (Array.isArray(options)) {
    for (const option of options) {
      const value = str(option, "value"),
        name = str(option, "name");
      if (!value || !name) continue;
      names[value] = name;
      for (const level of levels) names[`${value}-${level}`] = name;
    }
  }
  const available = field(field(result, "models"), "availableModels");
  if (Array.isArray(available)) {
    for (const item of available) {
      const id = str(item, "modelId"),
        name = str(item, "name");
      if (id && name && !names[id]) names[id] = name;
    }
  }
  return names;
}

export function remember(names: Record<string, string>) {
  ensureLoaded();
  let changed = false;
  for (const [id, name] of Object.entries(names)) {
    if (!id || !name || cache.get(id) === name) continue;
    cache.set(id, name);
    changed = true;
  }
  if (!changed || !loadedRoot) return;
  try {
    mkdirSync(loadedRoot, { recursive: true });
    writeFileSync(storePath(loadedRoot), JSON.stringify(Object.fromEntries(cache)), { mode: 0o600 });
  } catch {}
}

export function hasAny(): boolean {
  ensureLoaded();
  return cache.size > 0;
}

export function lookup(id: string): string {
  if (!id) return "";
  ensureLoaded();
  return cache.get(id) ?? "";
}

export function resolve(id: string): Model {
  const model = Model.resolve(id),
    name = lookup(id);
  if (name) model.name = new Text(name);
  return model;
}
