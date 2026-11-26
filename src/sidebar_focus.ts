import type * as viewerRef from "./viewer_ref";
//! Keyboard focus in the sidebar: a cursor in the workspace list or the agent
//! list. Plain arrows move it within its list, wrapping; prefixed ones move it
//! between the lists, as they move focus between panes. Opening a row is the
//! controller's.
import { isGroup, isHeading, isSubhead, sameTarget, type Entry, type Section, type Target } from "./sidebar";

/** A workspace row by id, or an agent list row by target. */
export type Cursor = { workspace: viewerRef.Workspace } | { entry: Target } | { archived: true };

export function same(a: Cursor, b: Cursor): boolean {
  if ("workspace" in a) return "workspace" in b && a.workspace === b.workspace;
  if ("archived" in a) return "archived" in b;
  return "entry" in b && sameTarget(a.entry, b.entry);
}
/** List rows a click opens: not a closing row, nor a workspace's subhead,
 * which only names it. */
export function stops(e: Entry): boolean {
  return e.exit === null && !(isSubhead(e.target) && e.target.checkout === null);
}
/** Rows the keyboard cursor steps to: in the compact tree, an open heading
 * is passed over for the rows under it, unless it is a workspace with none. */
export function steps(e: Entry): boolean {
  const passed = e.compact && isHeading(e.target) && !e.group.folded && !(isGroup(e.target) && e.group.agents === 0);
  return !passed && stops(e);
}
/** The focused agent's row, or the folded header standing in for it, else the list's first. */
function agentRow(entries: Entry[]): Cursor | null {
  const row = entries.find(e => e.focused && steps(e)) ?? entries.find(steps);
  return row ? { entry: row.target } : null;
}
/** Where focus enters: the agent list, else the current workspace's row. */
export function initial(current: viewerRef.Workspace, entries: Entry[]): Cursor {
  return agentRow(entries) ?? { workspace: current };
}

export class State {
  /** Selection keeps the presented pane in view, even after the last mark is cleared. */
  selecting = false;
  /** The cursor's place in its list, kept for when its row goes away. */
  private index = 0;
  /** The agent row the cursor left for the workspaces, to come back to. */
  private left: Target | null = null;
  constructor(
    public cursor: Cursor,
    /** The sidebar is folded and shows only this list, over the panes; the cursor stays in it. */
    public drawer: Section | null = null,
  ) {}
  /** The list the cursor moves in. */
  section(): Section {
    return this.drawer ?? ("entry" in this.cursor ? "agents" : "workspaces");
  }
  /** Whether `/` searches from here: the agent list, but not as a drawer,
   * since searching opens the whole sidebar. */
  searches(): boolean {
    return this.drawer === null && this.section() === "agents";
  }
  private list(workspaces: viewerRef.Workspace[], entries: Entry[], archived_at: number | null): Cursor[] {
    if (this.section() === "workspaces") {
      const rows: Cursor[] = workspaces.map(id => ({ workspace: id }));
      if (archived_at !== null) rows.splice(archived_at, 0, { archived: true });
      return rows;
    }
    const cursor = this.cursor;
    // An open workspace can keep the cursor when its first child is below the viewport.
    return entries
      .filter(
        e => steps(e) || (e.compact && isGroup(e.target) && "entry" in cursor && sameTarget(e.target, cursor.entry)),
      )
      .map(e => ({ entry: e.target }));
  }
  /** Keeps the cursor on its row, or the row now in its place when it closed. */
  reconcile(workspaces: viewerRef.Workspace[], entries: Entry[], archived_at: number | null = null): void {
    const list = this.list(workspaces, entries, archived_at);
    const i = list.findIndex(row => same(row, this.cursor));
    if (i >= 0) this.index = i;
    else if (list.length > 0) {
      this.index = Math.min(this.index, list.length - 1);
      this.cursor = list[this.index];
    }
  }
  /** One row down or up in the cursor's list, wrapping at either end. */
  move(workspaces: viewerRef.Workspace[], entries: Entry[], down: boolean, archived_at: number | null = null): void {
    this.reconcile(workspaces, entries, archived_at);
    const list = this.list(workspaces, entries, archived_at);
    if (list.length === 0) return;
    this.index = (this.index + (down ? 1 : list.length - 1)) % list.length;
    this.cursor = list[this.index];
  }
  /** Up from the agents to the current workspace, or down back to the agent
   * row it left; false when there is no list that way. */
  cross(current: viewerRef.Workspace, entries: Entry[], up: boolean): boolean {
    if (this.drawer) return false;
    const cursor = this.cursor;
    if (up && "entry" in cursor) {
      this.left = cursor.entry;
      this.cursor = { workspace: current };
      return true;
    }
    if (up || "entry" in cursor) return false;
    const left = this.left;
    const back = left && entries.some(e => steps(e) && sameTarget(e.target, left)) ? { entry: left } : null;
    this.cursor = back ?? agentRow(entries) ?? cursor;
    return this.cursor !== cursor;
  }
  /** Workspace rows as drawn: on a workspace, the cursor's row takes the current one's tint. */
  markWorkspaces<T extends { id: viewerRef.Workspace; active: boolean }>(workspaces: T[]): T[] {
    const cursor = this.cursor;
    if ("entry" in cursor) return workspaces;
    return workspaces.map(ws => ({ ...ws, active: "workspace" in cursor && ws.id === cursor.workspace }));
  }
  /** The list as drawn: the cursor's row is its one focused row. */
  mark(entries: Entry[]): Entry[] {
    const cursor = this.cursor;
    return entries.map(e => ({ ...e, focused: "entry" in cursor && sameTarget(cursor.entry, e.target) }));
  }
}
