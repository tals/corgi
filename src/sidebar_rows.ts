import * as viewerRef from "./viewer_ref";
import { View, isHeading, type Entry, type Target } from "./sidebar";
import * as rowGlide from "./row_glide";
const capacity = 2048;
/** Canonical key for a sidebar row target, matching `sameTarget`. */
function targetKey(t: Target): string {
  if (typeof t === "string") return `a:${t}`;
  if ("asleep" in t) return `z:${t.provider}\0${t.asleep}`;
  if ("group" in t) return `g:${t.group}`;
  if ("worktree" in t) return `w:${t.workspace}\0${t.worktree}`;
  if ("section" in t && "workspace" in t) return `u:${t.section ?? ""}\0${t.workspace}\0${t.checkout ?? ""}\0${t.run}`;
  if ("section" in t) return `s:${t.section}`;
  return `h:${JSON.stringify(t)}`;
}
// A ghost worktree can list an agent the sections also list.
const entryKey = (e: Entry) => `${targetKey(e.target)}\0${e.worktree?.path ?? ""}`;
/** Positions in `seq` outside one longest increasing run of it: the rows
 * that moved when the rest kept their order. */
export function outOfOrder(seq: number[]): number[] {
  const tails: number[] = [],
    previous: number[] = [];
  seq.forEach((value, i) => {
    let lo = 0,
      hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]] < value) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const run = new Set<number>();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) run.add(i);
  return seq.flatMap((_, i) => (run.has(i) ? [] : [i]));
}
/** Rows in the same group: the same checkout, and the same activity section. */
const sameGroup = (a: Entry, b: Entry) => a.worktree?.path === b.worktree?.path && a.section === b.section;
interface Stored {
  entry: Entry;
  at_ms: number;
  opening_ms: number | null;
  closing_ms: number | null;
  unbound_ms: number | null;
  occupied: boolean;
  seen: boolean;
  /** Rows above it in its column as last shown. */
  top: number;
  /** Which column it belongs to (0 in single-column mode). */
  column: 0 | 1;
  /** When it last changed groups, and its `top` before that. */
  moved: { at_ms: number; from: number } | null;
  /** When rows above it came or went, and where it showed then. */
  slid: { at_ms: number; from: number } | null;
}
const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
export class State {
  static duration_ms = 240;
  /** Rows pushed up or down step there a row at a time. */
  static slide_ms = 220;
  workspace: number | null = null;
  /** The next update's new rows fade in, as a group unfolds. */
  reveal = false;
  /** The next update's rows are where the user put them: none glides there. */
  private placed = false;
  slots: Stored[] = [];
  order: number[] = [];
  count = 0;
  discard() {
    this.workspace = null;
  }
  /** Rows the user dropped were drawn in their new places already. */
  place() {
    this.placed = true;
  }
  capture(slot: Stored, entry: Entry, now: number) {
    slot.entry = { ...entry };
    slot.at_ms = now;
    slot.closing_ms = null;
    slot.unbound_ms = null;
    slot.occupied = true;
  }
  view(slot: Stored, now: number): Entry {
    const entry = { ...slot.entry };
    if (slot.closing_ms !== null)
      entry.exit = {
        frame_ms: slot.at_ms,
        progress: Math.min(State.duration_ms, Math.max(0, now - slot.closing_ms)) / State.duration_ms,
      };
    if (slot.opening_ms !== null && now - slot.opening_ms < State.duration_ms)
      entry.enter = Math.max(now - slot.opening_ms, 0) / State.duration_ms;
    else entry.enter = null;
    entry.slide = this.slide(slot, now);
    const moved = slot.moved;
    entry.moved =
      moved !== null && now - moved.at_ms < rowGlide.total_ms
        ? { from: moved.from, ms: Math.max(now - moved.at_ms, 0) }
        : null;
    return entry;
  }
  /** Rows below or above where it lands a pushed row shows, `now`. */
  private slide(slot: Stored, now: number): number {
    const slid = slot.slid;
    if (slid === null || now - slid.at_ms >= State.slide_ms) return 0;
    return Math.round((slid.from - slot.top) * (1 - ease(Math.max(now - slid.at_ms, 0) / State.slide_ms)));
  }
  /** Whether a row is still moving to another group or stepping aside. */
  moving(now: number): boolean {
    return this.order.some(i => {
      const { moved, slid } = this.slots[i];
      return (
        (moved !== null && now - moved.at_ms < rowGlide.total_ms) ||
        (slid !== null && now - slid.at_ms < State.slide_ms)
      );
    });
  }
  /** Whether a row is still fading in or out. */
  fading(now: number): boolean {
    return this.order.some(i => {
      const { opening_ms, closing_ms } = this.slots[i];
      return (
        (opening_ms !== null && now - opening_ms < State.duration_ms) ||
        (closing_ms !== null && now - closing_ms < State.duration_ms)
      );
    });
  }
  update(workspace: number, live: Entry[], out: Entry[] = [], now = 0, columns?: readonly (0 | 1)[]): Entry[] {
    if (this.workspace !== workspace) {
      this.slots = [];
      this.order = [];
      this.count = 0;
      this.workspace = workspace;
    }
    const placed = this.placed;
    this.placed = false;
    const live_keys = new Set<string>();
    for (const entry of live) live_keys.add(entryKey(entry));
    const shown = new Set(this.order);
    const by_entry = new Map<string, number>(),
      by_target = new Map<string, number[]>(),
      free: number[] = [];
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      slot.seen = false;
      // Gliding from where it was would draw it away from where it was put.
      if (placed) slot.moved = slot.slid = null;
      if (slot.occupied && !shown.has(i) && !live_keys.has(entryKey(slot.entry))) slot.occupied = false;
      if (!slot.occupied) {
        free.push(i);
        continue;
      }
      const ek = entryKey(slot.entry);
      if (!by_entry.has(ek)) by_entry.set(ek, i);
      const tk = targetKey(slot.entry.target);
      let list = by_target.get(tk);
      if (!list) by_target.set(tk, (list = []));
      list.push(i);
    }
    let free_at = 0;
    const next: number[] = [],
      headers: Stored[] = [],
      arrivals = new Set<number>(),
      crossed = new Set<number>();
    let moved = false;
    for (let live_index = 0; live_index < live.length; live_index++) {
      const entry = live[live_index];
      const next_col: 0 | 1 = columns?.[live_index] ?? 0;
      const ek = entryKey(entry),
        tk = targetKey(entry.target);
      let index = by_entry.get(ek) ?? -1;
      // Listed under another checkout than before, an agent keeps its row.
      if (index < 0) {
        const candidates = by_target.get(tk);
        if (candidates) {
          for (const candidate of candidates) {
            const s = this.slots[candidate];
            if (s.occupied && !s.seen && !live_keys.has(entryKey(s.entry))) {
              index = candidate;
              break;
            }
          }
        }
      }
      if (index < 0 && free_at < free.length) index = free[free_at++];
      if (index < 0) {
        index = this.slots.length;
        this.slots.push({
          entry: { ...entry },
          at_ms: now,
          opening_ms: null,
          closing_ms: null,
          unbound_ms: null,
          occupied: false,
          seen: false,
          top: 0,
          column: next_col,
          moved: null,
          slid: null,
        });
      }
      const slot = this.slots[index],
        arrived = !slot.occupied,
        switched_column = !arrived && slot.column !== next_col,
        regrouped = !arrived && !switched_column && !sameGroup(slot.entry, entry),
        lost =
          slot.occupied &&
          viewerRef.isPane(entry.target) &&
          slot.entry.provider === entry.provider &&
          (slot.entry.conversation ?? 0) !== 0 &&
          (entry.conversation ?? 0) === 0 &&
          ["initializing", "unknown"].includes(entry.state);
      if (lost && slot.unbound_ms === null) slot.unbound_ms = now;
      const hold = lost && now - slot.unbound_ms! < 650;
      if (!hold) {
        this.capture(slot, entry, now);
        if (!by_entry.has(ek)) by_entry.set(ek, index);
      }
      slot.column = next_col;
      if (arrived) {
        arrivals.add(index);
        slot.opening_ms = entry.reopened || this.reveal ? now : null;
        slot.moved = null;
        slot.slid = null;
        if (isHeading(entry.target)) headers.push(slot);
        let list = by_target.get(tk);
        if (!list) by_target.set(tk, (list = []));
        list.push(index);
      } else if (switched_column) {
        // Cross-column moves fade in calmly at their destination instead of gliding vertically from the wrong column.
        crossed.add(index);
        slot.opening_ms = placed ? null : now;
        slot.moved = null;
        slot.slid = null;
      }
      if (regrouped && !placed && slot.closing_ms === null && sameGroup(slot.entry, entry)) {
        slot.moved = { at_ms: now, from: slot.top };
        moved = true;
      }
      slot.seen = true;
      if (slot.closing_ms === null && next.length < capacity) next.push(index);
    }
    // Rows that changed places within their column glide vertically; each column
    // is ordered independently so moves in one column never trigger slides in the other.
    const was = new Map(this.order.map((index, position) => [index, position]));
    for (const col of [0, 1] as const) {
      const kept = next.filter(
        i =>
          this.slots[i].column === col &&
          was.has(i) &&
          !arrivals.has(i) &&
          !crossed.has(i) &&
          this.slots[i].moved?.at_ms !== now &&
          !isHeading(this.slots[i].entry.target),
      );
      for (const k of placed ? [] : outOfOrder(kept.map(i => was.get(i)!))) {
        const slot = this.slots[kept[k]];
        slot.moved = { at_ms: now, from: slot.top };
        moved = true;
      }
    }
    const reveal = this.reveal;
    this.reveal = false;
    // A group the move or drop opens fades in; one it empties goes at once,
    // leaving the rows below where they land.
    const rearranged = moved || placed;
    if (rearranged) for (const slot of headers) slot.opening_ms = now;
    for (let position = 0; position < this.order.length; position++) {
      const index = this.order[position],
        slot = this.slots[index];
      if (!slot.seen && slot.closing_ms === null) {
        if (rearranged && isHeading(slot.entry.target)) continue;
        slot.closing_ms = now;
      }
      if (slot.closing_ms !== null && now - slot.closing_ms < State.duration_ms && next.length < capacity)
        next.splice(Math.min(position, next.length), 0, index);
    }
    for (const slot of this.slots)
      if (slot.occupied && !slot.seen && (slot.closing_ms === null || now - slot.closing_ms >= State.duration_ms))
        slot.occupied = false;
    const rows = [0, 0];
    for (const index of next) {
      const slot = this.slots[index];
      const col = slot.column;
      const at = rows[col];
      // A row pushed more than a row's height steps there; less, it just lands.
      if (
        shown.has(index) &&
        !arrivals.has(index) &&
        !crossed.has(index) &&
        slot.moved?.at_ms !== now &&
        slot.top !== at
      ) {
        const from = slot.top + this.slide(slot, now);
        slot.slid = Math.abs(at - from) > 1 && !reveal && !placed ? { at_ms: now, from } : null;
      }
      // A row that changed groups but lands about where it was has nowhere to glide.
      if (slot.moved?.at_ms === now && Math.abs(at - slot.moved.from) <= 1) slot.moved = null;
      slot.top = at;
      const gap = at === 0 && columns && slot.entry.group.gap ? 1 : 0;
      rows[col] = at + View.height(slot.entry) - gap;
    }
    this.order = next;
    this.count = next.length;
    out.splice(0, out.length, ...next.map(i => this.view(this.slots[i], now)));
    return out;
  }
}
