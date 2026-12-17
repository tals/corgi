import type { Section } from "./agent_order";
import * as sidebar from "./sidebar";
import type { Entry, Target } from "./sidebar";
import type { Agent } from "./viewer_ref";

const selectable = (e: Entry) => sidebar.isAgent(e.target) && e.exit === null && !e.worktree?.ghost;
const contains = (targets: readonly Target[], target: Target) => targets.some(t => sidebar.sameTarget(t, target));

/** Viewer-local marks and a range layered over the marks present when it began. */
export class Selection {
  targets: Agent[] = [];
  anchor: Target | null = null;
  visual = false;
  private range: { anchor: Agent; base: Agent[]; replaced: Set<Agent> } | null = null;
  private held: Entry[] | null = null;

  has(target: Target): boolean {
    return contains(this.targets, target);
  }
  active(): boolean {
    return this.targets.length > 0 || this.visual;
  }
  point(target: Target | null): void {
    this.anchor = target;
    this.range = null;
    this.visual = false;
  }
  toggle(target: Target): void {
    if (!sidebar.isAgent(target)) return;
    this.point(target);
    this.targets = this.has(target)
      ? this.targets.filter(t => !sidebar.sameTarget(t, target))
      : [...this.targets, target];
    if (!this.active()) this.held = null;
  }
  extend(entries: Entry[], target: Target): void {
    if (!sidebar.isAgent(target)) return;
    const order = entries.filter(selectable).map(e => e.target as Agent);
    const end = order.indexOf(target);
    if (end < 0) return;
    if (!this.range) {
      const anchor = this.anchor && sidebar.isAgent(this.anchor) && order.includes(this.anchor) ? this.anchor : target;
      this.anchor = anchor;
      this.range = { anchor, base: [...this.targets], replaced: new Set() };
    }
    // Folded marks stay selected, but only the currently shown rows can join the range.
    const visible = new Set(order);
    const selected = new Set(this.range.base);
    for (const t of this.targets) if (!visible.has(t)) selected.add(t);
    let start = order.indexOf(this.range.anchor);
    if (start < 0) {
      this.anchor = this.range.anchor = target;
      start = end;
    }
    for (const t of order.slice(Math.min(start, end), Math.max(start, end) + 1))
      if (!this.range.replaced.has(t)) selected.add(t);
    this.targets = [...selected];
  }
  move(entries: Entry[], cursor: Target, down: boolean): Target | null {
    const order = entries.filter(selectable).map(e => e.target);
    if (!order.length) return null;
    let index = order.findIndex(t => sidebar.sameTarget(t, cursor));
    if (index < 0) {
      const start = entries.findIndex(e => sidebar.sameTarget(e.target, cursor));
      const next = down
        ? entries.slice(start + 1).find(selectable)
        : entries.slice(0, Math.max(0, start)).reverse().find(selectable);
      if (!next) return null;
      this.anchor = next.target;
      index = order.findIndex(t => sidebar.sameTarget(t, next.target));
    } else index = Math.max(0, Math.min(order.length - 1, index + (down ? 1 : -1)));
    if (!this.anchor) this.anchor = cursor;
    this.extend(entries, order[index]);
    return order[index];
  }
  start(entries: Entry[], cursor: Target): void {
    if (this.visual) return this.commit(cursor);
    if (!entries.some(e => selectable(e) && sidebar.sameTarget(e.target, cursor))) return;
    this.point(cursor);
    this.visual = true;
    this.extend(entries, cursor);
  }
  commit(cursor: Target | null = this.anchor): void {
    this.point(cursor);
  }
  resetOrder(): void {
    this.commit();
    this.held = null;
  }
  all(entries: Entry[]): void {
    this.commit();
    for (const e of entries) if (selectable(e) && !this.has(e.target)) this.targets.push(e.target as Agent);
  }
  clear(): void {
    this.targets = [];
    this.anchor = null;
    this.range = null;
    this.visual = false;
    this.held = null;
  }
  escape(): boolean {
    if (this.visual && this.range) {
      this.targets = this.range.base;
      this.commit();
      if (!this.active()) this.held = null;
      return true;
    }
    if (!this.targets.length) return false;
    this.clear();
    return true;
  }
  keep(valid: (target: Agent) => boolean): number {
    const before = this.targets.length;
    this.targets = this.targets.filter(valid);
    if (this.range) {
      this.range.base = this.range.base.filter(valid);
      for (const { target } of this.held ?? [])
        if (sidebar.isAgent(target) && !valid(target)) this.range.replaced.add(target);
      if (!valid(this.range.anchor)) this.commit();
    }
    if (this.anchor && sidebar.isAgent(this.anchor) && !valid(this.anchor)) this.anchor = null;
    if (!this.active()) this.held = null;
    return before - this.targets.length;
  }
  /** Hold the unfolded order, then apply the current folds so hiding a range never loses it. */
  ordered(entries: Entry[], folded: ReadonlySet<Section>): Entry[] {
    if (!this.active()) {
      this.held = null;
      return entries;
    }
    this.held ??= entries.slice();
    const live = new Map(entries.map(e => [sidebar.targetKey(e.target), e]));
    const marked = new Set(this.targets);
    const result: Entry[] = [];
    let collapsed = false;
    for (const previous of this.held) {
      const target = previous.target;
      const current = live.get(sidebar.targetKey(target));
      if (sidebar.isMachine(target)) {
        collapsed = current?.group.folded ?? true;
        if (current) result.push(current);
        continue;
      }
      if (collapsed) continue;
      // Activity changes can remove a section from the live list while it still holds rows here.
      if (sidebar.isSection(target) || sidebar.isSubhead(target)) result.push(previous);
      else if (current && sidebar.isAgent(target))
        result.push({ ...current, section: previous.section, worktree: previous.worktree, marked: marked.has(target) });
      else if (current) result.push(current);
    }
    for (let i = result.length - 1; i >= 0; i--) {
      const { target, group } = result[i];
      if (sidebar.isGroup(target)) {
        if (group.folded) result.splice(i + 1, sidebar.groupEnd(result, i) - i - 1);
        continue;
      }
      if (!sidebar.isSection(target) && !sidebar.isSubhead(target)) continue;
      const end = sidebar.groupEnd(result, i);
      const members = result.slice(i + 1, end).filter(selectable);
      if (!members.length) {
        result.splice(i, 1);
        continue;
      }
      const hidden = sidebar.isSection(target) && folded.has(target.section);
      const counts = { ...group, agents: 0, working: 0, attention: 0, unread: 0, folded: hidden };
      for (const e of members)
        if (sidebar.tally(counts, e.state, e.attention, e.paused) === "unread") counts.unread += 1;
      result[i] = { ...result[i], group: counts, focused: hidden && members.some(e => e.focused) };
      if (hidden) result.splice(i + 1, end - i - 1);
    }
    return result;
  }
}
