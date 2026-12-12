import type * as viewerRef from "./viewer_ref";
import type { View } from "./sidebar";

const scroll_delay_ms = 400;
const scroll_step_ms = 180;

export class Drag {
  dragging = false;
  cancelled = false;
  drop: { index: number; y: number; column?: 0 | 1 } | null = null;
  preview: number | null = null;
  cols: number;
  rows: number;
  width: number;
  count: number;
  ids: viewerRef.Workspace[];
  compact: boolean;
  private source_column: 0 | 1 | null;
  private pointer: { x: number; y: number } | null = null;
  /** Whether the dragged row may land above another, as `update` last got it. */
  private allowed: (source: viewerRef.Workspace, before: viewerRef.Workspace) => boolean = () => true;
  private scroll_direction: -1 | 0 | 1 = 0;
  private scroll_at = 0;
  /** The column last scrolled by `scroll()` in compact two-column mode. */
  scroll_column: 0 | 1 = 0;
  constructor(
    view: View,
    ids: viewerRef.Workspace[],
    public source: number,
    public start_x: number,
    public start_y: number,
  ) {
    this.cols = view.cols;
    this.rows = view.rows;
    this.width = view.width;
    this.count = ids.length;
    this.ids = [...ids];
    this.compact = view.compact;
    this.source_column = view.compact && view.hasColumns() ? view.agentColumnAt(start_x) : null;
  }
  static init(view: View, ids: viewerRef.Workspace[], source: number, x: number, y: number) {
    return new Drag(view, ids, source, x, y);
  }
  cancel(): void {
    this.cancelled = true;
    this.drop = null;
    this.preview = null;
    this.scroll_direction = 0;
  }
  valid(view: View, ids: viewerRef.Workspace[]) {
    if (
      this.cols !== view.cols ||
      this.rows !== view.rows ||
      this.width !== view.width ||
      this.compact !== view.compact ||
      this.ids.length !== ids.length ||
      this.ids.some((id, i) => id !== ids[i])
    )
      this.cancelled = true;
    if (this.cancelled) {
      this.drop = null;
      this.preview = null;
      this.scroll_direction = 0;
    }
    return !this.cancelled;
  }
  /** `allowed` says whether the dragged row may land above another, or last
   * when that is itself; a refused drop shows nowhere. Edge scrolling reuses
   * the last one given. */
  update(
    view: View,
    ids: viewerRef.Workspace[],
    x: number,
    y: number,
    now = 0,
    allowed?: (source: viewerRef.Workspace, before: viewerRef.Workspace) => boolean,
  ) {
    if (allowed) this.allowed = allowed;
    this.pointer = { x, y };
    this.drop = null;
    this.preview = null;
    if (!this.valid(view, ids) || !this.dragging) return;
    const edge = view.workspaceDragEdge(x, y);
    if (edge !== this.scroll_direction) {
      this.scroll_direction = edge;
      this.scroll_at = now + scroll_delay_ms;
    }
    if (edge !== 0)
      y = this.compact
        ? Math.max(view.middle() + 2, Math.min(y, view.listEnd() - 1))
        : Math.max(2, Math.min(y, view.workspaceEnd() - 1));
    const drop = view.workspaceDrop(x, y);
    if (!drop) return;
    const preview = drop.index - Number(drop.index > this.source);
    const same_column = drop.column === undefined || this.source_column === null || drop.column === this.source_column;
    // A move that changes the order must be one the list allows.
    if (preview !== this.source) {
      const source = this.ids[this.source];
      if (!this.allowed(source, drop.index === this.count ? source : this.ids[drop.index])) return;
    }
    this.preview = preview;
    if (preview === this.source && same_column) return;
    this.drop = drop;
  }
  /** Whether the pointer rests at an edge of the list mid-drag. */
  scrolling(): boolean {
    return this.dragging && this.scroll_direction !== 0;
  }
  /** One step per tick, even after a stalled frame. A stationary pointer
   * keeps scrolling; re-entering an edge starts the pause again. */
  scroll(view: View, ids: viewerRef.Workspace[], now: number): number | null {
    if (!this.pointer) return null;
    this.update(view, ids, this.pointer.x, this.pointer.y, now);
    if (this.scroll_direction === 0 || now < this.scroll_at) return null;
    this.scroll_at = now + scroll_step_ms;
    if (this.compact && view.hasColumns()) {
      this.scroll_column = view.agentColumnAt(this.pointer.x);
      const target = view.agentColumnView(this.scroll_column);
      const offset = Math.max(0, Math.min(target.offset + this.scroll_direction, target.maxOffset()));
      return offset === target.offset ? null : offset;
    }
    this.scroll_column = 0;
    const current = this.compact ? view.offset : view.workspace_offset;
    const max = this.compact ? view.maxOffset() : view.workspaceMaxOffset();
    const offset = Math.max(0, Math.min(current + this.scroll_direction, max));
    return offset === current ? null : offset;
  }
  /** Recompute the drop after the viewport moves beneath the pointer. */
  scrolled(view: View, ids: viewerRef.Workspace[], now: number): void {
    if (this.pointer) this.update(view, ids, this.pointer.x, this.pointer.y, now);
  }
  before() {
    return this.drop ? (this.drop.index === this.count ? this.ids[this.source] : this.ids[this.drop.index]) : null;
  }
}
