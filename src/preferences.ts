//! Viewer preferences that survive restarts: what a person chooses, such as
//! shortcuts and theme, in config.json, and what viewers remember, such as
//! sidebar sizes, in viewer.json. Viewers on one machine share both. A release
//! switch steps the files down together for an older viewer.
//! A setting or shortcut this build can't use falls back alone and is
//! reported; saving rewrites only the fields it changes.
import { basename } from "node:path";
import { supportedPreset, parsePrefix, defaultPrefix, type Preset, type Prefix } from "./keymap";
import * as palette from "./palette";
import * as workspaceTint from "./workspace_tint";
import { Provider } from "./providers";
import * as effort from "./providers/effort";
import {
  isCompact,
  render_methods,
  sidebar_sorts,
  sortFor,
  type AgentListMode,
  type RenderMethod,
  type SidebarSorts,
  type Sort,
} from "./sidebar";
import * as worktreeFolder from "./worktree_folder";
import * as keybindings from "./keybindings";
import * as ghosttyIntegration from "./ghostty_integration";
import type { Binding } from "./bindings";
import * as preferenceFiles from "./preference_files";
import type { Paths } from "./preference_files";
import type { ViewerFiles as Files } from "./persist/revision_values";
import * as locale from "./locale";
import * as i18n from "./i18n";
import * as viewerMigrations from "./persist/viewer_migrations";
export type { Paths } from "./preference_files";
export const { path, configPath, paths, sharedLock } = preferenceFiles;
const { readRaw, same } = preferenceFiles;
const { upgrade } = viewerMigrations;

/** Resource readings shown in the sidebar. Disabling removes the row and,
 * once every attached viewer is off, stops the daemon's sampling. Settings
 * older builds kept beside `enabled` are ignored. */
export type Resources = { enabled: boolean };
/** Where an agent list was scrolled: workspace `workspace`'s own list, or the "All" list when null. */
export type SidebarPosition = "left" | "top" | "auto";
export const sidebar_positions: readonly SidebarPosition[] = ["left", "top", "auto"];
export type AgentScroll = { workspace: number | null; offset: number };
/** The model the Corgi prompt last picked, as `model_picker.Choice`. */
export type PromptModel = {
  provider: Provider;
  account: string;
  model: string;
  name: string;
  effort: effort.Effort | null;
};
export class Preferences {
  /** The last dragged sidebar width seeds new viewers; open ones keep their own. */
  sidebar_width = 28;
  /** The last dragged agents header row, seeding new viewers like the width;
   * null splits the sidebar in half. */
  sidebar_split: number | null = null;
  sidebar_position: SidebarPosition = "left";
  sidebar_height: number | null = null;
  /** The last viewer's agent list scroll seeds new viewers that show the same list. */
  agent_scroll: AgentScroll | null = null;
  /** Machine-qualified workspace order in the combined sidebar. */
  workspace_order: string[] = [];
  /** The active section's order, in `workspace_order`'s keys; kept for
   * machines out of sight, so their workspaces return to their places. */
  active_order: string[] = [];
  /** Active workspaces of every listed machine together on top. */
  combine_active_workspaces = false;
  preset: Preset = "corgi";
  prefix: Prefix = defaultPrefix;
  /** Action overrides; omitted actions inherit the selected preset. */
  keys: keybindings.Config = {};
  onboarding_complete = false;
  /** Unset follows this viewer's locale; CORGI_LANG overrides an explicit choice. */
  language: locale.Locale | undefined = undefined;
  resources: Resources = { enabled: true };
  /** Explicit sidebar render method; unset follows the default without saving it. */
  sidebar_render: RenderMethod | undefined = undefined;
  /** Explicit per-view sidebar agent sorts; unset views default to adaptive activity sorting. */
  sidebar_sorts: SidebarSorts | undefined = undefined;
  sidebar_brand_icons = true;
  /** Decorative sidebar corgi brightness, from off (0) to full (100). */
  corgi_intensity = 50;
  /** The workspace section's background tint, from off (0) to strong (100). */
  workspace_tint = 0;
  /** What the active workspaces' band adds to the section tint, from off (0) to strong (100). */
  workspace_active_tint = 0;
  /** The theme picked in setup or onboarding; unset, the terminal picks
   * (`palette.chosen`), and the file leaves it out. */
  theme: palette.Theme | undefined = undefined;
  /** Where the launcher puts a new worktree, as `worktree_folder.ts` reads it. */
  worktree_folder = worktreeFolder.default_template;
  /** The review panel's width, as last dragged. */
  review_width = 80;
  /** Rows the review panel's file list takes at most, as last dragged. */
  review_tree_rows = 9;
  /** The Corgi prompt's last pick; "auto", like unset, follows the strong
   * model of the agent run most. */
  prompt_model: PromptModel | "auto" | undefined = undefined;

  sidebarRender(): RenderMethod {
    return this.sidebar_render ?? "dual_workspace";
  }
  sidebarSort(render: RenderMethod = this.sidebarRender()): Sort {
    return sortFor(this.sidebar_sorts, render);
  }
  compactSidebar(): boolean {
    return isCompact(this.sidebarRender());
  }
  agentListMode(render: RenderMethod = this.sidebarRender()): AgentListMode {
    return { render, sort: this.sidebarSort(render) };
  }
  bindings(): readonly Binding[] {
    let cached = binding_cache.get(this);
    if (!cached || cached.preset !== this.preset || cached.keys !== this.keys || cached.prefix !== this.prefix) {
      cached = {
        preset: this.preset,
        prefix: this.prefix,
        keys: this.keys,
        table: table(this.preset, this.prefix, this.keys),
      };
      binding_cache.set(this, cached);
    }
    return cached.table;
  }
}
/** The bindings `keys` make under `preset` and `prefix`; throws when they can't be used together. */
function table(preset: Preset, prefix: Prefix, keys: keybindings.Config): Binding[] {
  keybindings.validatePrefix(keys, prefix);
  const resolved = keybindings.resolve(preset, keys);
  if (preset === "cmux") ghosttyIntegration.validate(resolved);
  return resolved;
}
const binding_cache = new WeakMap<
  Preferences,
  { preset: Preset; prefix: Prefix; keys: keybindings.Config; table: Binding[] }
>();
/** The fields config.json holds: what a person chooses. viewer.json holds the
 * rest, what viewers remember. */
const settings: readonly string[] = [
  "preset",
  "prefix",
  "keys",
  "language",
  "theme",
  "corgi_intensity",
  "workspace_tint",
  "workspace_active_tint",
  "resources",
  "sidebar_render",
  "sidebar_sorts",
  "sidebar_brand_icons",
  "worktree_folder",
  "sidebar_position",
  "combine_active_workspaces",
];
/** Something a file sets that this build skipped, or a file it can't read. */
export type Problem = { file: string; text: string };
/** What a read found. */
export type Reading = {
  prefs: Preferences;
  /** Files that can't be read, then each setting or shortcut that fell back to its default. */
  problems: Problem[];
};
type Raw = Record<string, unknown>;
/** Exports files at this build's revision for a reader at `target`. Older
 * viewers reject the whole file for one bad setting, so their copy contains
 * only settings they can use. The original config stays available on upgrade. */
export function downgrade(files: Files, target: string): Files {
  const legacy = ["3bc5f3ca7f53", "d495e64414cb", "67a3f5d4cd43"].includes(target);
  let input = files;
  if (legacy && files.config !== null) {
    const prefs = new Preferences(),
      skipped = new Set(readSettings(files.config, prefs).map(problem => problem.field)),
      config: Raw = {};
    for (const [key, value] of Object.entries(prefs))
      if (settings.includes(key) && Object.hasOwn(files.config, key) && !skipped.has(key) && value !== undefined)
        config[key] = value;
    // The prefix revision chooses the old default for values older builds cannot use.
    if (Object.hasOwn(files.config, "prefix")) config.prefix = files.config.prefix;
    input = { viewer: files.viewer, config };
  }
  const output = viewerMigrations.downgrade(input, target);
  if (legacy) {
    const prefix = output.config?.prefix;
    output.config = structuredClone(files.config);
    if (output.config && prefix !== undefined) output.config.prefix = prefix;
  }
  return output;
}
/** Both files as this build reads them, stepped in memory: nothing is written. */
export function inspect(where = paths()): Reading {
  const problems: Problem[] = [];
  let viewer: Raw | null = null,
    config: Raw | null = null,
    broken = false;
  try {
    viewer = readRaw(where.viewer);
  } catch (error) {
    problems.push(unreadable(where.viewer, error));
    broken = true;
  }
  try {
    config = readRaw(where.config);
  } catch (error) {
    problems.push(unreadable(where.config, error));
    // It exists, so settings left in viewer.json don't take its place.
    config = {};
  }
  const files = upgrade({ viewer: viewer ?? {}, config }),
    prefs = new Preferences();
  readState(files.viewer, prefs);
  // Viewers replace viewer.json whole, so only a hand edit leaves one they
  // can't read. Setup ran before it: onboarding and its imports must not run again.
  if (broken) prefs.onboarding_complete = true;
  for (const p of readSettings(files.config ?? {}, prefs))
    problems.push({ file: where.config, text: `${p.field}: ${p.reason}` });
  return { prefs, problems };
}
/** config.json alone, as live reload reads it; prefs is null when it can't be read. */
export function inspectConfig(where = paths()): { prefs: Preferences | null; problems: Problem[] } {
  let raw: Raw | null;
  try {
    raw = readRaw(where.config);
  } catch (error) {
    return { prefs: null, problems: [unreadable(where.config, error)] };
  }
  const problems: Problem[] = [];
  try {
    raw = upgrade({ viewer: readRaw(where.viewer) ?? {}, config: raw }).config;
  } catch (error) {
    problems.push(unreadable(where.viewer, error));
  }
  const prefs = new Preferences();
  return {
    prefs,
    problems: [
      ...problems,
      ...readSettings(raw ?? {}, prefs).map(p => ({ file: where.config, text: `${p.field}: ${p.reason}` })),
    ],
  };
}
/** viewer.json alone, as live reload reads it, with defaults for settings;
 * null when it can't be read. */
export function inspectViewer(file = path()): Preferences | null {
  const prefs = new Preferences();
  try {
    readState(upgrade({ viewer: readRaw(file) ?? {}, config: {} }).viewer, prefs);
  } catch {
    return null;
  }
  return prefs;
}
function unreadable(file: string, error: unknown): Problem {
  const reason = (error as Error).message;
  return { file, text: i18n.t`can't be read (${reason}); using defaults until it's repaired` };
}
export function read(where = paths()): Preferences {
  return inspect(where).prefs;
}
/** Loads startup preferences, optionally persisting the import and migration together. */
export function load(migrating = false): Preferences {
  let where: Paths;
  try {
    where = paths();
  } catch {
    return new Preferences();
  }
  const saved = read(where);
  const finish = () => {
    if (migrating) {
      try {
        return save(where, () => {}, { migrate: true });
      } catch {}
    }
    return saved;
  };
  if (saved.onboarding_complete || !process.env.CORGI_SOCKET) return finish();
  // Older builds kept preferences beside an overridden socket. Carry a
  // completed setup forward once; the shared files then take precedence.
  let old: Raw | null;
  try {
    old = readRaw(`${process.env.CORGI_SOCKET}.viewer.json`);
  } catch {
    return finish();
  }
  if (old === null) return finish();
  const legacy = new Preferences();
  const imported = upgrade({ viewer: old, config: null });
  readState(imported.viewer, legacy);
  readSettings(imported.config ?? {}, legacy);
  if (!legacy.onboarding_complete) return finish();
  // Its keymap carries forward only into a config.json it makes: one already
  // there, such as one restored from dotfiles, keeps its own choices. Without
  // a shared viewer.json, the old one stands in for it.
  const carry = (files: Files, { disk }: Context) => {
    if (files.viewer.onboarding_complete === true) return;
    files.viewer.onboarding_complete = true;
    if (disk.config !== null) return;
    const defaults = new Preferences(),
      chosen: Raw = {};
    if (legacy.preset !== defaults.preset) chosen.preset = legacy.preset;
    if (legacy.prefix !== defaults.prefix) chosen.prefix = legacy.prefix;
    if (Object.keys(chosen).length) files.config = { ...files.config, ...chosen };
  };
  try {
    return save(where, carry, { base: old, strict: false, migrate: true });
  } catch {
    // Keep the legacy setup in memory even if another viewer is saving it.
    try {
      return plan(where, carry, { base: old, strict: false }).prefs;
    } catch {
      return saved;
    }
  }
}
/** Brings both files to this build's revision.
 * Throws when another viewer holds the lock. */
export function migrate(where = paths()): void {
  save(where, () => {}, { migrate: true });
}
/** Saves the given fields, each in its file, and keeps the rest as another viewer may have left them. */
export function update(changes: Partial<Preferences>, where = paths()): void {
  save(where, (files, { current, skipped }) => {
    for (const [key, value] of Object.entries(changes)) {
      if (!settings.includes(key)) {
        assign(files.viewer, key, value);
        continue;
      }
      // A newer build's fields in the same object stay.
      const saved = files.config?.[key],
        next = object(saved) && object(value) ? { ...saved, ...value } : value;
      // A choice that changes nothing leaves config.json as it is, so one
      // linked read-only still works; one replacing a value this build skips
      // still clears it.
      if (same((current as unknown as Raw)[key], next) && !skipped.includes(key)) continue;
      files.config ??= {};
      assign(files.config, key, next);
    }
  });
}
function object(value: unknown): value is Raw {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
/** Sets `key`, or removes it for undefined, which JSON leaves out anyway. */
function assign(raw: Raw, key: string, value: unknown): void {
  if (value === undefined) delete raw[key];
  else raw[key] = value;
}
/** An editor must not overwrite shortcuts changed by another viewer. Skipped
 * entries stay unless the editor changes their action; some may now apply. */
export function updateKeys(expected: Preferences, keys: keybindings.Config, where = paths()): Preferences {
  return save(where, (files, { current, skipped }) => {
    if (current.preset !== expected.preset || current.prefix !== expected.prefix || !same(current.keys, expected.keys))
      throw Error("Shortcuts changed on disk. Reopen the editor before saving.");
    const chosen = keybindings.parse(keys),
      next: Raw = { ...chosen };
    const written = files.config?.keys;
    if (object(written)) {
      // Keep an accepted alias's spelling so a skipped canonical entry keeps its slot.
      for (const name of Object.keys(written)) {
        const id = keybindings.canonical(name);
        if (id && name !== id && !skipped.includes(`keys.${name}`) && Object.hasOwn(next, id)) {
          next[name] = next[id];
          delete next[id];
        }
      }
      for (const [name, value] of Object.entries(written)) {
        const id = keybindings.canonical(name) ?? name;
        if (skipped.includes(`keys.${name}`) && !Object.hasOwn(next, name) && same(current.keys[id], chosen[id]))
          next[name] = value;
      }
    }
    files.config = { ...files.config, keys: next };
  });
}
/** The prefix editor shares the binding editor's stale-read check. */
export function updatePrefix(expected: Preferences, prefix: Prefix, where = paths()): Preferences {
  return save(where, (files, { current }) => {
    if (current.preset !== expected.preset || current.prefix !== expected.prefix || !same(current.keys, expected.keys))
      throw Error("Shortcuts changed on disk. Reopen the editor before saving.");
    files.config = { ...files.config, prefix };
  });
}
/** Writes `value` whole: its settings to config.json and the rest to viewer.json. */
export function write(value: Preferences, where = paths()): void {
  save(
    where,
    files => {
      files.config = {};
      files.viewer = { format: viewerMigrations.current };
      for (const [key, field] of Object.entries(value))
        assign(settings.includes(key) ? files.config : files.viewer, key, field);
    },
    { strict: false, migrate: true },
  );
}
type Options = {
  /** Upgrade the files at startup. */
  migrate?: boolean;
  /** Unless false, an edit that would make another setting or shortcut fall back throws. */
  strict?: boolean;
  /** What stands in for a missing viewer.json. */
  base?: Raw;
};
/** What an edit sees besides the files: the settings they hold before it,
 * those this build skipped, and the files as read. */
type Context = { current: Preferences; skipped: string[]; disk: { viewer: Raw | null; config: Raw | null } };
type Edit = (files: Files, context: Context) => void;
type Plan = {
  disk: Context["disk"];
  files: Files;
  prefs: Preferences;
  /** Files this build can't read, which it never writes. */
  unreadable: { viewer: boolean; config: boolean };
};
/** Applies an edit to the files on disk. An unreadable file is never written
 * and blocks migration, since viewer.json may still hold settings. */
function plan(where: Paths, edit: Edit, options: Options = {}): Plan {
  const attempt = (file: string): { raw: Raw | null; error: Error | null } => {
    try {
      return { raw: readRaw(file), error: null };
    } catch (error) {
      return { raw: null, error: error as Error };
    }
  };
  const viewer = attempt(where.viewer),
    config = attempt(where.config),
    disk = { viewer: viewer.raw, config: config.raw };
  // An unreadable config.json still exists: settings left in viewer.json don't take its place.
  const start = {
    viewer: viewer.raw ?? (viewer.error ? {} : (options.base ?? {})),
    config: config.error ? {} : config.raw,
  };
  // Unstamped files hold settings that must move before config.json is created.
  const base = !viewer.error && !config.error && (options.migrate || !start.viewer.format) ? upgrade(start) : start;
  const files = structuredClone(base),
    current = new Preferences();
  readState(files.viewer, current);
  const skipped = readSettings(files.config ?? {}, current).map(p => p.field);
  edit(files, { current, skipped, disk });
  // Until settings have moved, an unreadable viewer.json may hold them, so none save.
  const blocked = {
    viewer: viewer.error && { file: where.viewer, error: viewer.error },
    config: config.error
      ? { file: where.config, error: config.error }
      : viewer.error && config.raw === null && { file: where.viewer, error: viewer.error },
  };
  for (const part of ["viewer", "config"] as const) {
    const block = blocked[part];
    if (block && !same(files[part], base[part])) throw cantRead(block.file, block.error);
  }
  if (!same(files.config, base.config) && viewerMigrations.older(base))
    throw Error("Corgi changed versions. Reopen the viewer to edit settings.");
  const prefs = new Preferences();
  readState(files.viewer, prefs);
  if (viewer.error) prefs.onboarding_complete = true;
  const added = readSettings(files.config ?? {}, prefs).find(p => !skipped.includes(p.field));
  if (options.strict !== false && added !== undefined) throw Error(`${added.field}: ${added.reason}`);
  return { disk, files, prefs, unreadable: { viewer: viewer.error !== null, config: config.error !== null } };
}
/** Saves `edit` under the locks: config.json first, so a viewer that stops
 * between the two writes leaves viewer.json at its old revision, and the
 * same steps run again. Each file is written only when it changed, and
 * neither when either would be too large to read back. */
function save(where: Paths, edit: Edit, options: Options = {}): Preferences {
  return preferenceFiles.locked(where, () => {
    const { disk, files, prefs, unreadable } = plan(where, edit, options);
    const writes: [string, string][] = [];
    if (!unreadable.config && files.config !== null && !same(files.config, disk.config))
      writes.push([where.config, preferenceFiles.serialize(where.config, files.config)]);
    if (!unreadable.viewer && !same(files.viewer, disk.viewer))
      writes.push([where.viewer, preferenceFiles.serialize(where.viewer, files.viewer)]);
    for (const [file, text] of writes) preferenceFiles.atomicWrite(file, text);
    return prefs;
  });
}
function cantRead(file: string, error: Error): Error {
  const name = basename(file),
    reason = error.message;
  return Error(i18n.t`Can't read ${name} (${reason}); repair it before saving preferences.`);
}
/** A setting, such as `prefix` or `keys.new`, that fell back to its default. */
type Skipped = { field: string; reason: string };
/** viewer.json's fields. Viewers write them, so one that isn't valid, from a
 * hand edit or a newer build, falls back quietly. */
function readState(d: Record<string, any>, v: Preferences): void {
  const whole = (value: unknown, min: number): value is number =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= 65535;
  // Only an explicit false runs onboarding: a garbled value comes from a hand edit after setup.
  if ("onboarding_complete" in d) v.onboarding_complete = d.onboarding_complete !== false;
  if (whole(d.sidebar_width, 0)) v.sidebar_width = Math.max(d.sidebar_width, 20);
  if (whole(d.sidebar_split, 0)) v.sidebar_split = d.sidebar_split;
  if (whole(d.sidebar_height, 0)) v.sidebar_height = d.sidebar_height;
  if (whole(d.review_width, 0)) v.review_width = d.review_width;
  if (whole(d.review_tree_rows, 1)) v.review_tree_rows = d.review_tree_rows;
  // A pick this build can't read, such as a provider it doesn't know, falls back.
  if ("prompt_model" in d) v.prompt_model = promptModel(d.prompt_model) ?? undefined;
  const scroll = d.agent_scroll;
  if (
    scroll &&
    typeof scroll === "object" &&
    !Array.isArray(scroll) &&
    (scroll.workspace === null || (Number.isInteger(scroll.workspace) && scroll.workspace > 0)) &&
    Number.isInteger(scroll.offset) &&
    scroll.offset >= 0
  )
    v.agent_scroll = { workspace: scroll.workspace, offset: scroll.offset };
  const keys = (order: unknown): string[] | null =>
    Array.isArray(order) && order.length <= 10000 && order.every((key: unknown) => typeof key === "string")
      ? [...new Set<string>(order)]
      : null;
  v.workspace_order = keys(d.workspace_order) ?? v.workspace_order;
  v.active_order = keys(d.active_order) ?? v.active_order;
}
const enums = {
  preset: ["corgi", "tmux", "herdr", "cmux"],
  sidebar_position: sidebar_positions,
  sidebar_render: render_methods,
} as const;
/** config.json's fields, each read alone: one this build can't use keeps its
 * default and names itself, without costing the others. */
function readSettings(d: Record<string, any>, v: Preferences): Skipped[] {
  const problems: Skipped[] = [];
  const skip = (field: string, reason: string) => problems.push({ field, reason });
  const unexpected = (field: string) => skip(field, i18n.t`unexpected value; using the default`);
  if ("language" in d) {
    // A language from a newer build falls back quietly.
    if (typeof d.language !== "string") unexpected("language");
    else v.language = locale.locales.includes(d.language as locale.Locale) ? (d.language as locale.Locale) : undefined;
  }
  for (const [key, values] of Object.entries(enums)) {
    if (!(key in d)) continue;
    if ((values as readonly string[]).includes(d[key])) (v as any)[key] = d[key];
    else {
      const list = values.join(", ");
      skip(key, i18n.t`use one of ${list}`);
    }
  }
  if ("sidebar_brand_icons" in d) {
    if (typeof d.sidebar_brand_icons === "boolean") v.sidebar_brand_icons = d.sidebar_brand_icons;
    else unexpected("sidebar_brand_icons");
  }
  if ("sidebar_sorts" in d) {
    const written = d.sidebar_sorts;
    if (!written || typeof written !== "object" || Array.isArray(written)) unexpected("sidebar_sorts");
    else {
      const sorts: SidebarSorts = {};
      for (const [key, value] of Object.entries(written)) {
        if (!(render_methods as readonly string[]).includes(key)) {
          const list = render_methods.join(", ");
          skip(`sidebar_sorts.${key}`, i18n.t`use one of ${list}`);
        } else if (!(sidebar_sorts as readonly string[]).includes(value as string)) {
          const list = sidebar_sorts.join(", ");
          skip(`sidebar_sorts.${key}`, i18n.t`use one of ${list}`);
        } else {
          sorts[key as RenderMethod] = value as Sort;
        }
      }
      if (Object.keys(sorts).length > 0) v.sidebar_sorts = sorts;
    }
  }
  if ("prefix" in d) {
    const prefix = parsePrefix(d.prefix);
    if (prefix !== null) v.prefix = prefix;
    else skip("prefix", i18n.t`use a single key chord, such as f9 or ctrl+space; Escape is reserved`);
  }
  if ("corgi_intensity" in d) {
    const intensity = d.corgi_intensity,
      min = 0,
      max = 100;
    if (Number.isInteger(intensity) && intensity >= min && intensity <= max) v.corgi_intensity = intensity;
    else skip("corgi_intensity", i18n.t`use a whole number from ${min} to ${max}`);
  }
  for (const key of ["workspace_tint", "workspace_active_tint"] as const) {
    if (!(key in d)) continue;
    // A tint that isn't a whole percent reads as off.
    const tint = workspaceTint.parse(d[key]),
      min = 0,
      max = 100;
    if (tint !== null) v[key] = tint;
    else skip(key, i18n.t`use a whole number from ${min} to ${max}`);
  }
  if ("theme" in d) {
    // A theme from a newer build falls back quietly.
    if (typeof d.theme !== "string") unexpected("theme");
    else v.theme = palette.parseTheme(d.theme) ?? undefined;
  }
  if ("worktree_folder" in d) {
    const problem = typeof d.worktree_folder === "string" ? worktreeFolder.problem(d.worktree_folder) : null;
    if (typeof d.worktree_folder !== "string") unexpected("worktree_folder");
    else if (problem !== null) skip("worktree_folder", problem);
    else v.worktree_folder = d.worktree_folder;
  }
  if ("resources" in d) {
    const resources = d.resources;
    if (
      !resources ||
      typeof resources !== "object" ||
      Array.isArray(resources) ||
      ("enabled" in resources && typeof resources.enabled !== "boolean")
    )
      unexpected("resources");
    else v.resources = { enabled: resources.enabled ?? true };
  }
  if ("combine_active_workspaces" in d) {
    if (typeof d.combine_active_workspaces === "boolean") v.combine_active_workspaces = d.combine_active_workspaces;
    else unexpected("combine_active_workspaces");
  }
  v.preset = supportedPreset(v.preset);
  if ("keys" in d) {
    const written = d.keys;
    if (!written || typeof written !== "object" || Array.isArray(written)) unexpected("keys");
    else v.keys = shortcuts(v.preset, v.prefix, written, skip);
  }
  return problems;
}
/** The shortcuts that can be used together. One that can't be used costs
 * only its own action: where two clash, the later in the file gives way, so
 * the first that works wins, and overrides that only work together, such as
 * two key sets trading keys, stay together. */
function shortcuts(
  preset: Preset,
  prefix: Prefix,
  written: Record<string, unknown>,
  skip: (field: string, reason: string) => void,
): keybindings.Config {
  const memo = `${preset}\n${prefix}\n${JSON.stringify(written)}`,
    hit = resolved.get(memo);
  if (hit) {
    for (const [field, reason] of hit.skipped) skip(field, reason);
    return { ...hit.keys };
  }
  const skipped: [string, string][] = [],
    note = (field: string, reason: string) => skipped.push([field, reason]);
  const keys: keybindings.Config = {},
    names: Record<string, string> = {};
  for (const [name, value] of Object.entries(written)) {
    try {
      for (const [id, shortcut] of Object.entries(keybindings.parse({ [name]: value }))) {
        // Two spellings of one action, such as `worktrees` and `worktrees:0`: the first stays.
        if (Object.hasOwn(keys, id)) {
          const earlier = names[id];
          note(`keys.${name}`, i18n.t`${earlier} already sets this action`);
          continue;
        }
        keys[id] = shortcut;
        names[id] = name;
      }
    } catch (error) {
      note(`keys.${name}`, (error as Error).message);
    }
  }
  const order = Object.keys(keys),
    candidates = { ...keys },
    rejected = new Map<string, string>();
  for (;;) {
    try {
      table(preset, prefix, keys);
      break;
    } catch (error) {
      const at = culprits(error).filter(id => Object.hasOwn(keys, id));
      // An error that names none still drops one, the last, so this ends.
      const id = (at.length ? at : Object.keys(keys)).reduce((a, b) => (order.indexOf(a) > order.indexOf(b) ? a : b));
      rejected.set(id, (error as Error).message);
      delete keys[id];
    }
  }
  // A clash may have hidden a usable shortcut behind one that was itself rejected.
  let restored: boolean;
  do {
    restored = false;
    for (const id of order) {
      if (!rejected.has(id)) continue;
      const retry = { ...keys, [id]: candidates[id] };
      try {
        table(preset, prefix, retry);
        keys[id] = candidates[id];
        rejected.delete(id);
        restored = true;
      } catch (error) {
        rejected.set(id, (error as Error).message);
      }
    }
  } while (restored);
  for (const [id, reason] of rejected) note(`keys.${names[id]}`, reason);
  // Problems in file order, as the person reads them.
  const position = (field: string) => Object.keys(written).indexOf(field.slice("keys.".length));
  skipped.sort((a, b) => position(a[0]) - position(b[0]));
  if (resolved.size >= 8) resolved.delete(resolved.keys().next().value!);
  resolved.set(memo, { keys: { ...keys }, skipped });
  for (const [field, reason] of skipped) skip(field, reason);
  return keys;
}
/** Shortcuts already resolved, by what was written: every read of an
 * unchanged config.json would otherwise rebuild a table per clash. */
const resolved = new Map<string, { keys: keybindings.Config; skipped: [string, string][] }>();
/** Drops memoized shortcut resolutions (used by pooled test viewers). */
export function clearCache(): void {
  resolved.clear();
}
/** The overrides an error from `table` blames, by action id. */
function culprits(error: unknown): readonly string[] {
  if (error instanceof keybindings.InvalidKeys) return error.ids;
  if (error instanceof ghosttyIntegration.Clash) return error.actions.map(keybindings.id);
  return [];
}
function promptModel(value: any): PromptModel | "auto" | null {
  if (value === "auto") return "auto";
  if (!value || typeof value !== "object") return null;
  const provider = Provider.parse(value.provider),
    { account, model, name } = value;
  if (!provider || typeof account !== "string" || typeof model !== "string" || typeof name !== "string") return null;
  return { provider, account, model, name, effort: effort.parse(value.effort) };
}
