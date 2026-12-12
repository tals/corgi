import { basename, dirname, join, isAbsolute } from "node:path";
import { mkdir, open, rename, readFile, realpath, stat } from "node:fs/promises";
import { Model, boundLabel, max_label, max_workspaces } from "./layout";
import * as migrations from "./persist/migrations";
import * as state_formats from "./persist/state_formats";
import { Order, Pins, key as agentKey, type Section } from "./agent_order";
import * as errors from "./errors";
import * as archiveSummary from "./archive_summary";
import { Stars, type Session as StarredSession } from "./agent_stars";
import { Ref, State } from "./trackers/git_push";
import { Commits } from "./trackers/git_status";
import { Window } from "./usage/tokens";
import type { Snapshot as Worktrees } from "./worktrees";
import * as workspaceActivity from "./workspace_activity";
/** Moves workspace `id` above `before`, or last when `before` is itself. */
export function moveBefore(items: { id: number }[], id: number, before: number): void {
  const from = items.findIndex(w => w.id === id);
  if (from < 0 || !items.some(w => w.id === before)) throw Error("NoWorkspace");
  const [w] = items.splice(from, 1);
  items.splice(before === id ? items.length : items.findIndex(w => w.id === before), 0, w);
}
export class Workspace {
  static Id = { none: 0, first: 1, next: (id: number) => id + 1 };
  private title: string;
  model = new Model();
  agent_order = new Order();
  /** Starred agents' order; the saved and wire field keeps its original name. */
  pinned_agents = new Pins();
  starred_sessions = new Stars();
  /** The conversation last seen in each live starred slot. */
  star_bindings = new Map<string, StarredSession>();
  /** The order inside each activity section: the user's, with an agent
   * that enters a section put first. */
  activity_order = new Order();
  /** The order by recent user interaction: the user's, with an agent
   * reopened from hibernation or sent a message put first. */
  recent_order = new Order();
  /** Agents brought back with a place in `activity_order`, by key, until first seen. */
  restored = new Set<string>();
  /** The last section by `pane:N` or `headless:N`; null for a plain shell. */
  sections = new Map<string, Section | null>();
  /** The agents, by key, held in working until their first turn. */
  starting = new Set<string>();
  /** The live slots that have held an agent, so one that drops its provider keeps its place. */
  agent_slots = new Set<string>();
  last_agent: string | null = null;
  /** The launcher rows hidden in this workspace only. */
  launcher_hidden: string[] = [];
  launcher_order: string[] = [];
  /** The pane a viewer last used here, for the next viewer to open on. */
  focus = 0;
  archived = false;
  archive_summary: archiveSummary.Summary | null = null;
  /** The activity clock at its last activity; 0 until first seen. */
  active_at = 0;
  group: workspaceActivity.Group = "active";
  /** Archived by auto-order, until unarchived. */
  auto_archived = false;
  git_ahead: bigint | null = null;
  git_ref = new Ref();
  git_push = new State();
  git_commits = new Commits();
  worktrees: Worktrees | null = null;
  git_epoch = 0;
  away = new Window();
  constructor(
    public id: number,
    public cwd: string,
    name = folderName(cwd),
  ) {
    this.title = Workspace.valid(name);
  }
  /** Takes up a saved activity order, where each agent keeps its place until it moves on. */
  restoreActivity(order: Order) {
    this.activity_order = order;
    this.restored = new Set(order.items.map(agentKey));
  }
  name() {
    return this.title;
  }
  /** Points the workspace at another folder; false when it's already there. */
  move(cwd: string) {
    if (cwd === this.cwd) return false;
    this.cwd = cwd;
    this.resetGit();
    return true;
  }
  resetGit() {
    this.git_epoch++;
    this.worktrees = null;
    this.git_ahead = null;
    this.git_ref = new Ref();
    this.git_push = new State();
    this.git_commits = new Commits();
  }
  rename(value: string) {
    this.title = Workspace.valid(value);
  }
  private static valid(value: string) {
    const name = label(value);
    if (!name) throw Error("InvalidName");
    return name;
  }
}
/** The name a workspace takes from its folder when given none. */
export const folderName = (cwd: string) => label(basename(cwd) || "/");
/** A workspace name as kept, untrimmed: non-ASCII text survives. */
export const label = (value: string, max = max_label) => boundLabel(value, true, max);
export class Store {
  items: Workspace[] = [];
  next_id = 1;
  next_pane_id = 1;
  static statePath(socket: string) {
    const e = process.env;
    if (e.CORGI_ENV_DIR) return join(e.CORGI_ENV_DIR, "state", "corgi", "workspaces.json");
    if (e.CORGI_SOCKET !== undefined) return `${socket}.workspaces.json`;
    if (e.XDG_STATE_HOME) return join(e.XDG_STATE_HOME, "corgi", "workspaces.json");
    if (!e.HOME) throw Error("NoHome");
    return join(e.HOME, ".local", "state", "corgi", "workspaces.json");
  }
  /** Saves the workspaces, the one viewers open on and the auto-order clock.
   * Returns the serialized state once it is on disk. */
  async save(
    path: string,
    selected: number,
    auto_order: workspaceActivity.Saved | null = null,
    previous?: string,
  ): Promise<string> {
    const data = JSON.stringify(
      {
        version: migrations.workspaces_version,
        format: state_formats.workspaces.current,
        active: selected,
        next_id: this.next_id,
        workspaces: this.items.map(w => ({
          id: w.id,
          name: w.name(),
          cwd: w.cwd,
          archived: w.archived,
          archive_summary: w.archive_summary,
          active_at: w.active_at,
          group: w.group,
        })),
        auto_order,
      },
      null,
      2,
    );
    if (data === previous) return data;
    await mkdir(dirname(path), { recursive: true });
    const temp = path + ".tmp";
    const f = await open(temp, "w", 0o600);
    try {
      await f.writeFile(data);
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(temp, path);
    return data;
  }
  /** The saved workspaces; null when there's no file. Gives the one viewers
   * open on, and the saved auto-order clock as found, for the runtime to check. */
  async load(path: string): Promise<{ selected: number; auto_order: unknown } | null> {
    let bytes: string;
    try {
      bytes = await readFile(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    if (Buffer.byteLength(bytes) > 1024 * 1024) throw Error("FileTooBig");
    const invalid = (): never => {
      throw Error("InvalidWorkspaceState");
    };
    let d: any;
    try {
      d = migrations.decode("workspaces", bytes).value;
    } catch (error) {
      // The steps are shared with checkpoints, and name their errors for them.
      if (errors.is(error, "InvalidCheckpoint")) invalid();
      throw error;
    }
    if (!Array.isArray(d.workspaces) || d.workspaces.length > max_workspaces) invalid();
    const items: Workspace[] = [];
    for (const x of d.workspaces) {
      if (
        !Number.isInteger(x.id) ||
        x.id <= 0 ||
        x.id >= d.next_id ||
        items.some(w => w.id === x.id) ||
        typeof x.name !== "string" ||
        !label(x.name) ||
        typeof x.cwd !== "string" ||
        !isAbsolute(x.cwd)
      )
        invalid();
      if (x.archived !== undefined && typeof x.archived !== "boolean") invalid();
      const item = new Workspace(x.id, x.cwd, x.name);
      item.archived = x.archived === true;
      item.archive_summary = archiveSummary.restore(x.archive_summary);
      item.active_at = workspaceActivity.activeAt(x.active_at);
      item.group = workspaceActivity.group(x.group);
      items.push(item);
    }
    // With every workspace closed or archived, none is active.
    if (d.active === Workspace.Id.none ? items.some(w => !w.archived) : !items.some(w => w.id === d.active)) invalid();
    this.items = items;
    this.next_id = d.next_id;
    return { selected: d.active as number, auto_order: d.auto_order ?? null };
  }
  index(id: number) {
    const i = this.items.findIndex(w => w.id === id);
    return i < 0 ? null : i;
  }
  get(id: number) {
    return this.items.find(w => w.id === id) ?? null;
  }
  owner(pane: number) {
    return this.items.find(w => w.model.tabForPane(pane) !== null) ?? null;
  }
  moveBefore(id: number, before: number) {
    moveBefore(this.items, id, before);
  }
  static async directory(path: string) {
    const home = process.env.HOME ?? ".",
      expanded = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path || ".";
    const p = await realpath(expanded);
    if (!(await stat(p)).isDirectory()) throw Error("NotDir");
    return p;
  }
  /** Adds a workspace, named for its folder when `name` is blank. */
  async add(name: string, cwd: string) {
    const dir = await Store.directory(cwd);
    if (this.items.length >= max_workspaces) throw Error("TooManyWorkspaces");
    const w = new Workspace(this.next_id, dir, label(name) ? name : folderName(dir));
    this.items.push(w);
    this.next_id++;
    return w.id;
  }
  /** Renames a workspace whose name another has: "Foo" beside "Foo" and
   * "Foo · 4" becomes "Foo · 5". The name is numbered as it is, so one
   * that already ends in a number, like "Release · 2024", keeps it. */
  distinguish(id: number) {
    const w = this.get(id);
    if (!w) throw Error("NoWorkspace");
    const others = new Set(this.items.filter(o => o !== w).map(o => o.name()));
    const root = w.name();
    if (!others.has(root)) return;
    const separator = " · ";
    let n = 1;
    for (const o of others) {
      const m = o.startsWith(root + separator) ? /^\d{1,6}$/.exec(o.slice(root.length + separator.length)) : null;
      if (m) n = Math.max(n, Number(m[0]));
    }
    const numbered = (n: number) => {
      const suffix = separator + n;
      return label(root, max_label - Buffer.byteLength(suffix)) + suffix;
    };
    // A root cut short for the number can meet a name the scan missed.
    while (others.has(numbered(++n)));
    w.rename(numbered(n));
  }
  rename(id: number, name: string) {
    const w = this.get(id);
    if (!w) throw Error("NoWorkspace");
    w.rename(name);
  }
  /** Renames a workspace unless `name` is null, and moves it unless `cwd`
   * is null: a rename keeps a folder that has since disappeared. */
  async edit(id: number, name: string | null, cwd: string | null) {
    const w = this.get(id);
    if (!w) throw Error("NoWorkspace");
    const dir = cwd === null ? null : await Store.directory(cwd);
    if (name !== null) w.rename(name);
    if (dir !== null) w.move(dir);
  }
}
