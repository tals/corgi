import type * as viewerRef from "./viewer_ref";
import type { Section } from "./agent_order";
import {
  hasFlatActivity,
  hasSections,
  isAgent,
  isGroup,
  isLink,
  isMachine,
  isSection,
  isSubhead,
  type AgentListMode,
  type View,
  type Target,
} from "./sidebar";
import { sameTarget } from "./agent_navigation";

const scroll_delay_ms = 400;
const scroll_step_ms = 180;
/** Reorder the manual list, starred agents, an activity section, or the compact recent list. */
export type Action = "move" | "starred" | "place" | "recent";
/** An agent row dragged in the list. Hand-sorted, it moves within its workspace.
 * By activity, it stays in its group. Dragging never changes its star. */
export class Drag {
  dragging = false;
  cancelled = false;
  drop: { index: number; y: number; column?: 0 | 1 } | null = null;
  preview: number | null = null;
  action: Action = "move";
  cols: number;
  rows: number;
  width: number;
  compact: boolean;
  count: number;
  ids: Target[];
  target: Target;
  /** The rows the agent can move among: its workspace's when sorted by hand,
   * or its section by activity, past the worktree labels in each. */
  first: number;
  end: number;
  starred: boolean;
  private sections: (Section | null)[] | null;
  /** Each row's workspace, by the subhead over it; null where none says. */
  owners: (viewerRef.Workspace | null)[];
  private pointer: { x: number; y: number } | null = null;
  private scroll_direction: -1 | 0 | 1 = 0;
  private scroll_at = 0;
  /** The column last scrolled by `scroll()`, 0 in single-column mode. */
  scroll_column: 0 | 1 = 0;
  constructor(
    view: View,
    public source: number,
    public start_x: number,
    public start_y: number,
    public workspace: viewerRef.Workspace,
    public current: number,
    public mode: AgentListMode = { render: "dual_all", sort: "manual" },
  ) {
    this.cols = view.cols;
    this.rows = view.rows;
    this.width = view.width;
    this.compact = view.compact;
    this.count = view.entries.length;
    this.ids = view.entries.map(e => e.target);
    this.target = this.ids[source];
    // Hand-sorted and flat-adaptive rows stay with their workspace; worktree labels never stop them.
    const flat_recent = hasFlatActivity(mode);
    const bound = hasSections(mode) ? isSection : (t: Target) => isGroup(t) || isMachine(t) || isLink(t);
    let first = source;
    while (first > 0 && !bound(view.entries[first - 1].target)) first--;
    let end = source + 1;
    while (end < view.entries.length && !bound(view.entries[end].target)) end++;
    this.sections =
      mode.render === "unified_workspace" && mode.sort === "activity" ? view.entries.map(e => e.section) : null;
    this.starred =
      flat_recent && !this.sections ? view.entries[source].starred : view.entries[source].section === "starred";
    if (this.sections) {
      const section = this.sections[source];
      this.first = first;
      for (let i = source - 1; i >= first; i--)
        if (isAgent(this.ids[i]) && this.sections[i] !== section) {
          this.first = i + 1;
          break;
        }
      this.end = source + 1;
      for (let i = source + 1; i < end; i++) {
        if (!isAgent(this.ids[i])) continue;
        if (this.sections[i] !== section) break;
        this.end = i + 1;
      }
    } else if (flat_recent) {
      let last_starred = -1;
      for (let i = first; i < end; i++)
        if (isAgent(view.entries[i].target) && view.entries[i].starred) last_starred = i;
      this.first = this.starred ? first : last_starred >= 0 ? last_starred + 1 : first;
      this.end = this.starred ? last_starred + 1 : end;
    } else {
      this.first = first;
      this.end = end;
    }
    let owner: viewerRef.Workspace | null = null;
    this.owners = view.entries.map(e => {
      if (isSection(e.target) || isGroup(e.target) || isMachine(e.target)) owner = null;
      else if (isSubhead(e.target)) owner = e.target.workspace;
      return owner;
    });
  }
  static init(
    view: View,
    source: number,
    x: number,
    y: number,
    workspace: viewerRef.Workspace,
    current: number,
    mode?: AgentListMode,
  ) {
    return new Drag(view, source, x, y, workspace, current, mode);
  }
  valid(view: View, current: number) {
    if (
      this.cols !== view.cols ||
      this.rows !== view.rows ||
      this.width !== view.width ||
      this.compact !== view.compact ||
      this.current !== current ||
      this.count !== view.entries.length
    )
      this.cancelled = true;
    if (!this.cancelled)
      for (let i = 0; i < view.entries.length; i++)
        if (
          !sameTarget(this.ids[i], view.entries[i].target) ||
          view.entries[i].exit != null ||
          (this.sections && this.sections[i] !== view.entries[i].section)
        )
          this.cancelled = true;
    if (
      !this.cancelled &&
      !this.sections &&
      hasFlatActivity(this.mode) &&
      view.entries[this.source].starred !== this.starred
    )
      this.cancelled = true;
    if (this.cancelled) {
      this.drop = null;
      this.preview = null;
      this.scroll_direction = 0;
    }
    return !this.cancelled;
  }
  update(view: View, current: number, x: number, y: number, now = 0) {
    this.pointer = { x, y };
    this.drop = null;
    this.preview = null;
    if (!this.valid(view, current) || !this.dragging) return;
    const edge = view.agentDragEdge(x, y);
    if (edge !== this.scroll_direction) {
      this.scroll_direction = edge;
      this.scroll_at = now + scroll_delay_ms;
    }
    if (edge !== 0) y = Math.max(view.agents().middle() + 2, Math.min(y, view.listEnd() - 1));
    let drop = view.agentDrop(x, y);
    if (!drop) return;
    if (!hasSections(this.mode)) {
      if (drop.index < this.first || drop.index > this.end) return;
      const action = this.sections
        ? this.starred
          ? "starred"
          : "place"
        : hasFlatActivity(this.mode)
          ? "recent"
          : "move";
      this.reorder(drop, action);
      return;
    }
    if (drop.index === this.first - 1 && isSection(this.ids[drop.index]))
      drop = { ...drop, index: this.first, y: drop.y + 1 };
    if (drop.index >= this.first && drop.index <= this.end && this.own(drop.index))
      this.reorder(drop, this.starred ? "starred" : "place");
  }
  /** Whether the pointer rests at an edge of the list mid-drag. */
  scrolling(): boolean {
    return this.dragging && this.scroll_direction !== 0;
  }
  /** One entry per tick, even after a stalled frame. A stationary pointer
   * keeps scrolling; re-entering an edge starts the pause again. */
  scroll(view: View, current: number, now: number): number | null {
    if (!this.pointer) return null;
    this.update(view, current, this.pointer.x, this.pointer.y, now);
    if (this.scroll_direction === 0 || now < this.scroll_at) return null;
    this.scroll_at = now + scroll_step_ms;
    this.scroll_column = view.hasColumns() ? view.agentColumnAt(this.pointer.x) : 0;
    const target = view.hasColumns() ? view.agentColumnView(this.scroll_column) : view;
    const offset = Math.max(0, Math.min(target.offset + this.scroll_direction, target.maxOffset()));
    return offset === target.offset ? null : offset;
  }
  /** Recompute the drop after the viewport moves beneath the pointer. */
  scrolled(view: View, current: number, now: number): void {
    if (this.pointer) this.update(view, current, this.pointer.x, this.pointer.y, now);
  }
  /** Whether a drop above row `index` lands among the agent's own workspace's
   * rows: the order it changes is that workspace's, so it can go nowhere else. */
  private own(index: number): boolean {
    const mine = this.owners[this.source];
    if (mine === null) return true;
    const above = index > 0 && !isSection(this.ids[index - 1]) ? this.owners[index - 1] : (this.owners[index] ?? null);
    return above === null || above === mine;
  }
  /** Previews the row at `drop`, unless that leaves it where it is: above
   * itself or the agent after it, past any subhead between. */
  private reorder(drop: { index: number; y: number }, action: Action) {
    const lands = this.agentFrom(drop.index);
    if (lands === this.source || lands === this.agentFrom(this.source + 1)) {
      this.preview = this.source;
      return;
    }
    this.preview = drop.index - Number(drop.index > this.source);
    this.action = action;
    this.drop = drop;
  }
  /** The first agent row from `index`, past any subhead there; null past the
   * agent's last neighbour. */
  private agentFrom(index: number): number | null {
    while (index < this.end && !isAgent(this.ids[index])) index += 1;
    return index < this.end ? index : null;
  }
  /** The agent the dragged one lands above; null when it goes last. */
  before(): number | null {
    return this.drop ? this.agentFrom(this.drop.index) : null;
  }
}
