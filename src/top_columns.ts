//! Two-column layout planner for the top sidebar band, designed to minimize
//! cross-column UI thrashing on manual and automatic agent moves.
import * as i18n from "./i18n";
import type { Section } from "./agent_order";
import {
  View,
  entryKey,
  hasSections,
  isGroup,
  isHeading,
  isLink,
  isMachine,
  isSection,
  isSubhead,
  sameMode,
  type AgentListMode,
  type Entry,
} from "./sidebar";
export { entryKey };

/** Minimum agents-area width (in cells) required to split into two columns. */
export const min_width = 68;

/** Column divider x inside the agents view: col 0 is [0, split), col 1 is [split, width). */
export function splitX(width: number): number {
  return Math.floor(width / 2);
}

/** Sections placed in the active (left) column in Dual Sorted mode. */
const active_sections = new Set<Section>(["starred", "working"]);

export type Strategy = "activity" | "workspace" | "flat";

export interface Plan {
  strategy: Strategy;
  left: number[];
  right: number[];
  column: (0 | 1)[];
  left_empty?: string;
  right_empty?: string;
}

function entrySection(e: Entry): Section | null {
  if (e.section !== null) return e.section;
  if (isSection(e.target)) return e.target.section;
  if (isSubhead(e.target)) return e.target.section;
  return null;
}

function isWorktreeLabel(e: Entry): boolean {
  return isSubhead(e.target) || (isHeading(e.target) && "worktree" in e.target);
}

interface Block {
  key: string;
  indices: number[];
  rows: number;
}

/** Groups entries into atomic workspace blocks (preserving machine headers and
 * leading ghost worktree rows above their first workspace). Returns empty when
 * fewer than two real workspace groups exist so single-workspace lists use flat split. */
function workspaceBlocks(entries: readonly Entry[]): Block[] {
  let groups = 0;
  for (const e of entries) if (isGroup(e.target)) groups++;
  if (groups < 2) return [];
  const blocks: Block[] = [];
  let pending: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (isMachine(e.target)) {
      pending.push(i);
    } else if (isGroup(e.target)) {
      const indices = [...pending, i];
      pending = [];
      blocks.push({
        key: `g:${e.target.group}`,
        indices,
        rows: indices.reduce((sum, idx) => sum + View.height(entries[idx]), 0),
      });
    } else if (blocks.length > 0) {
      const last = blocks[blocks.length - 1];
      last.indices.push(i);
      last.rows += View.height(e);
    } else {
      pending.push(i);
    }
  }
  if (pending.length > 0) {
    blocks.push({
      key: entryKey(entries[pending[0]]),
      indices: pending,
      rows: pending.reduce((sum, idx) => sum + View.height(entries[idx]), 0),
    });
  }
  return blocks;
}

function balancedBlockSplit(blocks: readonly Block[]): number {
  const total = blocks.reduce((sum, b) => sum + b.rows, 0);
  let left = 0;
  let best_k = 1;
  let best_diff = Infinity;
  for (let k = 1; k < blocks.length; k++) {
    left += blocks[k - 1].rows;
    const diff = Math.abs(left - (total - left));
    if (diff < best_diff) {
      best_diff = diff;
      best_k = k;
    }
  }
  return best_k;
}

/**
 * Stateful planner for two-column top-sidebar layouts.
 *
 * Anti-thrashing guarantees:
 * - `activity` mode: semantic split (active/needs-you vs quiet/done).
 * - `workspace` mode (2+ workspaces): sticky workspace-block split; within-workspace
 *   agent moves cause 0 cross-column changes.
 * - `flat` mode (single workspace / flat list): column-major min-switch split with
 *   slack absorption so moves from col 1 -> col 0 don't eject col 0's bottom row
 *   while slack remains.
 * - Hover stabilization: while `freeze` is active, automatic reorders update row
 *   contents in place without yanking rows out from under the pointer.
 */
export class Planner {
  private last_mode: AgentListMode | null = null;
  private last_list: string | null | undefined = undefined;
  private last_strategy: Strategy | null = null;
  /** Key of the first workspace block in col 1 (sticky across agent moves). */
  private split_workspace: string | null = null;
  /** Keys of workspace blocks previously in col 1 (fallback when split_workspace closes). */
  private prev_right_blocks: string[] = [];
  /** Previous flat-list keys in col 0 and col 1 for minimum-switch hysteresis. */
  private flat_left = new Set<string>();
  private flat_right = new Set<string>();
  /** Last assigned flat column per key, retained briefly so exiting rows fade in place. */
  private flat_last_col = new Map<string, 0 | 1>();
  private flat_k = 0;
  /** Previous column per entry in activity mode so hover freeze holds rows in place. */
  private activity_column = new Map<string, 0 | 1>();
  /** Last unfrozen entry order for hover stabilization. */
  private stable_order: string[] = [];

  reset(): void {
    this.last_mode = null;
    this.last_list = undefined;
    this.last_strategy = null;
    this.split_workspace = null;
    this.prev_right_blocks = [];
    this.flat_left.clear();
    this.flat_right.clear();
    this.flat_last_col.clear();
    this.flat_k = 0;
    this.activity_column.clear();
    this.stable_order = [];
  }

  /** Accepts the latest live order immediately (call after manual user actions). */
  unfreeze(): void {
    this.stable_order = [];
  }

  /** Current sticky right-column anchor workspace key, if any. */
  workspaceSplit(): string | null {
    return this.split_workspace;
  }

  /**
   * Pin the workspace split so workspace `key` starts column 1.
   * Useful after dragging a workspace explicitly into column 0 or column 1.
   */
  pinWorkspaceSplit(group_key: string | null): void {
    this.split_workspace = group_key;
  }

  /**
   * While `freeze` is true (e.g. pointer hovering inside the top band), preserves
   * existing entries' relative order while updating their live state/text in place.
   * Removed entries disappear and newly added entries appear beside their neighbor.
   */
  stabilize(live: Entry[], freeze: boolean): Entry[] {
    if (!freeze || this.stable_order.length === 0) {
      this.stable_order = live.map(entryKey);
      return live;
    }
    const by_key = new Map<string, Entry>();
    const live_keys = new Set<string>();
    for (const e of live) {
      const k = entryKey(e);
      if (!by_key.has(k)) by_key.set(k, e);
      live_keys.add(k);
    }
    const kept: string[] = [];
    const placed = new Set<string>();
    for (const k of this.stable_order) {
      if (live_keys.has(k) && !placed.has(k)) {
        kept.push(k);
        placed.add(k);
      }
    }
    // Insert brand-new entries (e.g. newly spawned agent or newly unfolded group)
    // right after their live predecessor so structural changes still appear naturally.
    for (let i = 0; i < live.length; i++) {
      const k = entryKey(live[i]);
      if (placed.has(k)) continue;
      let at = -1;
      for (let prev = i - 1; prev >= 0; prev--) {
        const idx = kept.indexOf(entryKey(live[prev]));
        if (idx >= 0) {
          at = idx + 1;
          break;
        }
      }
      if (at >= 0) kept.splice(at, 0, k);
      else kept.unshift(k);
      placed.add(k);
    }
    this.stable_order = kept;
    return kept.map(k => by_key.get(k)!);
  }

  /** Computes the two-column partition for `entries` in a band of `list_rows` height. */
  plan(
    entries: readonly Entry[],
    mode: AgentListMode,
    list_rows: number,
    frozen = false,
    list: string | null = null,
  ): Plan {
    if (!sameMode(this.last_mode, mode) || this.last_list !== list) {
      this.split_workspace = null;
      this.prev_right_blocks = [];
      this.flat_left.clear();
      this.flat_right.clear();
      this.flat_k = 0;
      this.activity_column.clear();
      this.last_mode = mode;
      this.last_list = list;
      this.last_strategy = null;
    }
    if (hasSections(mode)) {
      this.last_strategy = "activity";
      return this.planActivity(entries, frozen);
    }
    const blocks = workspaceBlocks(entries);
    if (blocks.length >= 2) {
      if (this.last_strategy !== "workspace") {
        this.split_workspace = null;
        this.prev_right_blocks = [];
      }
      this.last_strategy = "workspace";
      return this.planWorkspaces(entries, blocks, frozen);
    }
    if (this.last_strategy !== "flat") {
      this.flat_left.clear();
      this.flat_right.clear();
      this.flat_k = 0;
    }
    this.last_strategy = "flat";
    return this.planFlat(entries, list_rows, frozen);
  }

  private planActivity(entries: readonly Entry[], frozen: boolean): Plan {
    const left: number[] = [];
    const right: number[] = [];
    const column: (0 | 1)[] = new Array(entries.length);
    const next_columns = new Map<string, 0 | 1>();
    for (let i = 0; i < entries.length; i++) {
      const k = entryKey(entries[i]);
      const sec = entrySection(entries[i]);
      const live_col: 0 | 1 = sec === null || active_sections.has(sec) ? 0 : 1;
      const col: 0 | 1 = frozen && this.activity_column.has(k) ? this.activity_column.get(k)! : live_col;
      column[i] = col;
      next_columns.set(k, col);
      if (col === 0) left.push(i);
      else right.push(i);
    }
    if (!frozen || this.activity_column.size === 0) this.activity_column = next_columns;
    else for (const [k, col] of next_columns) if (!this.activity_column.has(k)) this.activity_column.set(k, col);
    return {
      strategy: "activity",
      left,
      right,
      column,
      left_empty: entries.length > 0 && left.length === 0 ? i18n.t`No active agents` : undefined,
      right_empty: entries.length > 0 && right.length === 0 ? i18n.t`No ready or idle agents` : undefined,
    };
  }

  private planWorkspaces(entries: readonly Entry[], blocks: readonly Block[], frozen: boolean): Plan {
    let split = -1;
    if (this.split_workspace !== null) {
      const idx = blocks.findIndex(b => b.key === this.split_workspace);
      if (idx >= 1 && idx < blocks.length) split = idx;
    }
    // If the anchor workspace closed, fall back to the next surviving right-column workspace.
    if (split < 0 && this.prev_right_blocks.length > 0) {
      const right_set = new Set(this.prev_right_blocks);
      const idx = blocks.findIndex((b, i) => i >= 1 && right_set.has(b.key));
      if (idx >= 1 && idx < blocks.length) split = idx;
    }
    if (split < 0) split = balancedBlockSplit(blocks);
    if (!frozen || this.split_workspace === null) {
      this.split_workspace = blocks[split].key;
      this.prev_right_blocks = blocks.slice(split).map(b => b.key);
    }
    const left: number[] = [];
    const right: number[] = [];
    const column: (0 | 1)[] = new Array(entries.length);
    for (let b = 0; b < blocks.length; b++) {
      const col: 0 | 1 = b < split ? 0 : 1;
      for (const idx of blocks[b].indices) {
        column[idx] = col;
        if (col === 0) left.push(idx);
        else right.push(idx);
      }
    }
    return { strategy: "workspace", left, right, column };
  }

  private planFlat(entries: readonly Entry[], list_rows: number, frozen: boolean): Plan {
    const n = entries.length;
    if (n === 0) return { strategy: "flat", left: [], right: [], column: [] };

    // Leading workspace/machine header and server links stay at the top of column 0.
    let prefix = 0;
    while (
      prefix < n &&
      (isMachine(entries[prefix].target) || isGroup(entries[prefix].target) || isLink(entries[prefix].target))
    ) {
      prefix++;
    }
    const tail = entries.slice(prefix);
    if (tail.length <= 1) {
      if (!frozen) {
        this.flat_k = tail.length;
        this.flat_left = new Set(tail.filter(e => e.exit === null).map(entryKey));
        this.flat_right.clear();
        for (const k of this.flat_left) this.flat_last_col.set(k, 0);
      }
      const left = entries.map((_, i) => i);
      return { strategy: "flat", left, right: [], column: new Array(n).fill(0) };
    }

    const prefix_rows = entries.slice(0, prefix).reduce((sum, e) => sum + View.height(e), 0);
    const tail_heights = tail.map(e => View.height(e));
    const tail_total = tail_heights.reduce((a, b) => a + b, 0);

    // Prefix sums of tail row heights: cum[k] = rows of tail[0..k-1].
    const cum = new Array<number>(tail.length + 1);
    cum[0] = 0;
    for (let i = 0; i < tail.length; i++) cum[i + 1] = cum[i] + tail_heights[i];

    const validSplit = (k: number): boolean => {
      if (k < 1 || k > tail.length) return false;
      // Don't leave a lone worktree subhead stranded at the bottom of column 0.
      if (k < tail.length && isWorktreeLabel(tail[k - 1])) return false;
      return true;
    };
    let min_k = tail.length;
    for (let cand = 1; cand <= tail.length; cand++) {
      if (validSplit(cand)) {
        min_k = cand;
        break;
      }
    }
    const cap = Math.max(list_rows, prefix_rows + cum[min_k], 4);

    const chooseBalanced = (): number => {
      // Leave 1 row of slack in col 0 when everything fits in 2 columns so
      // a subsequent promotion into col 0 is absorbed without spilling.
      const total_rows = prefix_rows + tail_total;
      const target_left =
        total_rows <= cap * 2 - 2
          ? Math.min(Math.ceil(total_rows / 2), Math.max(prefix_rows + 1, cap - 1))
          : Math.min(cap, Math.ceil(total_rows / 2));
      let best_k = min_k;
      let best_score = Infinity;
      for (let k = min_k; k <= tail.length; k++) {
        if (!validSplit(k)) continue;
        const left_rows = prefix_rows + cum[k];
        if (left_rows > cap && k > min_k) break;
        const score = Math.abs(left_rows - target_left);
        if (score < best_score) {
          best_score = score;
          best_k = k;
        }
      }
      return best_k;
    };

    let k: number;
    const has_history = this.flat_left.size > 0 || this.flat_right.size > 0;
    if (!has_history) {
      k = chooseBalanced();
    } else {
      // Minimum-switch solver: find k minimizing the number of items that
      // changed columns relative to the previous frame, subject to cap.
      const keys = tail.map(entryKey);
      const wasRight = (i: number) =>
        this.flat_right.has(keys[i]) || (tail[i].exit !== null && this.flat_last_col.get(keys[i]) === 1);
      const wasLeft = (i: number) =>
        this.flat_left.has(keys[i]) || (tail[i].exit !== null && this.flat_last_col.get(keys[i]) === 0);
      // pre_right[k] = how many items in tail[0..k-1] were previously in col 1
      const pre_right = new Array<number>(tail.length + 1);
      pre_right[0] = 0;
      for (let i = 0; i < tail.length; i++) pre_right[i + 1] = pre_right[i] + (wasRight(i) ? 1 : 0);
      // suf_left[k] = how many items in tail[k..end] were previously in col 0
      const suf_left = new Array<number>(tail.length + 1);
      suf_left[tail.length] = 0;
      for (let i = tail.length - 1; i >= 0; i--) suf_left[i] = suf_left[i + 1] + (wasLeft(i) ? 1 : 0);

      let best_k = -1;
      let best_switches = Infinity;
      let best_dist = Infinity;
      let best_balance = Infinity;
      for (let cand = min_k; cand <= tail.length; cand++) {
        if (!validSplit(cand)) continue;
        const left_rows = prefix_rows + cum[cand];
        if (left_rows > cap && cand > min_k) break;
        const switches = pre_right[cand] + suf_left[cand];
        const dist = Math.abs(cand - this.flat_k);
        const right_rows = tail_total - cum[cand];
        const balance = Math.abs(left_rows - right_rows);
        if (
          switches < best_switches ||
          (switches === best_switches && (dist < best_dist || (dist === best_dist && balance < best_balance)))
        ) {
          best_switches = switches;
          best_dist = dist;
          best_balance = balance;
          best_k = cand;
        }
      }
      k = best_k >= 1 ? best_k : chooseBalanced();
      // If col 1 drained completely while col 0 is tall and not frozen, rebalance.
      if (!frozen && k === tail.length && prefix_rows + tail_total >= Math.max(4, Math.floor(cap * 0.75))) {
        k = chooseBalanced();
      }
    }

    const has_exiting = tail.some(e => e.exit !== null);
    if ((!frozen || !has_history) && !has_exiting) {
      this.flat_k = k;
      this.flat_left = new Set(tail.slice(0, k).map(entryKey));
      this.flat_right = new Set(tail.slice(k).map(entryKey));
      if (this.flat_last_col.size > 512) this.flat_last_col.clear();
      for (const key of this.flat_left) this.flat_last_col.set(key, 0);
      for (const key of this.flat_right) this.flat_last_col.set(key, 1);
    }

    const split_idx = prefix + k;
    const left: number[] = [];
    const right: number[] = [];
    const column: (0 | 1)[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const col: 0 | 1 = i < split_idx ? 0 : 1;
      column[i] = col;
      if (col === 0) left.push(i);
      else right.push(i);
    }
    return { strategy: "flat", left, right, column };
  }
}
