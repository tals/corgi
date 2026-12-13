//! Document-space selection and Ghostty-style drag gesture for the full-pane
//! file viewer. Selection endpoints live in source rows and display columns so
//! selections survive vertical/horizontal scrolling, edge autoscroll, resizes
//! and tail-log block loads, and copy true source text rather than clipped
//! screen cells.
import { type Canvas, sourceGlyph } from "./canvas";
import { double_click_ms } from "./clock";
import type { Source } from "./file_source";
import { type Reader, tab_width } from "./file_view";
import * as palette from "./palette";
import { codepointWidth } from "./text";

/** Ghostty's selection autoscroll tick interval (1 row per tick). */
export const autoscroll_ms = 15;

export type Autoscroll = "none" | "up" | "down";
export type Mode = "cell" | "word" | "line";

/** A cell in document space: 0-based `Source` row and 0-based display column
 * (`Infinity` reaches the end of the line). */
export interface Point {
  row: number;
  col: number;
}
/** A selection in reading order. */
export interface Range {
  from: Point;
  to: Point;
  mode: Mode;
}
/** Pane layout and scroll state needed to map pane cells to document points. */
export interface Viewport {
  reader: Reader;
  rows: number;
  cols: number;
  code: boolean;
  shift: number;
  text_col: number;
}
/** Summary of an active selection for footer status display. */
export interface Summary {
  from_line: number | null;
  to_line: number | null;
  lines: number;
  chars: number | null;
}

const stripCr = (line: string): string => (line.endsWith("\r") ? line.slice(0, -1) : line);
const charWidth = (raw: string, col: number): number =>
  raw === "\t" ? tab_width - (col % tab_width) : Math.max(0, codepointWidth(sourceGlyph(raw).codePointAt(0)!));

export function lineDisplayWidth(line: string): number {
  const text = stripCr(line);
  let col = 0;
  for (let at = 0; at < text.length;) {
    const raw = String.fromCodePoint(text.codePointAt(at)!);
    col += charWidth(raw, col);
    at += raw.length;
  }
  return col;
}

/** Extracts characters from `line` spanning inclusive display columns `[from_col, to_col]`. */
export function extractLine(line: string, from_col: number, to_col: number): string {
  const text = stripCr(line);
  if (from_col <= 0 && to_col === Infinity) return text;
  if (to_col < from_col || to_col < 0) return "";
  let col = 0,
    out = "",
    included = false;
  for (let at = 0; at < text.length;) {
    const raw = String.fromCodePoint(text.codePointAt(at)!);
    const width = charWidth(raw, col);
    if (width === 0) {
      if (included) out += raw;
      at += raw.length;
      continue;
    }
    if (col > to_col) break;
    const end = col + width - 1;
    if (raw === "\t") {
      const lo = Math.max(col, from_col),
        hi = Math.min(end, to_col);
      if (lo <= hi) {
        out += from_col <= col && to_col >= end ? "\t" : " ".repeat(hi - lo + 1);
        included = true;
      } else included = false;
    } else if (col <= to_col && end >= from_col) {
      out += raw;
      included = true;
    } else included = false;
    col += width;
    at += raw.length;
  }
  return out;
}

/** Extracts the true source text covered by `range`, including full middle lines
 * and any lines inside closed folds spanned by the selection. */
export function extractText(source: Source, range: Range): string {
  if (source.count === 0) return "";
  const r0 = Math.max(0, Math.min(range.from.row, source.count - 1)),
    r1 = Math.max(r0, Math.min(range.to.row, source.count - 1));
  if (r0 === r1) return extractLine(source.line(r0), range.from.col, range.to.col);
  const out: string[] = [extractLine(source.line(r0), range.from.col, Infinity)];
  for (let r = r0 + 1; r < r1; r++) out.push(stripCr(source.line(r)));
  out.push(extractLine(source.line(r1), 0, range.to.col));
  return out.join("\n");
}

type TokenKind = "word" | "space" | "bracket" | "punct";
const word_char = /[\p{L}\p{N}_]/u;
const bracket_char = /^[()[\]{}'"`,.;:]$/;
function tokenKind(ch: string): TokenKind {
  if (ch === " " || ch === "\t") return "space";
  if (word_char.test(ch)) return "word";
  if (bracket_char.test(ch)) return "bracket";
  return "punct";
}

/** Inclusive display-column bounds of the word/token at `target_col`, or null past EOL. */
export function wordBounds(line: string, target_col: number): { start: number; end: number } | null {
  if (target_col < 0) return null;
  const text = stripCr(line);
  let col = 0,
    run_kind: TokenKind | null = null,
    run_start = 0,
    run_end = -1;
  const finish = (): { start: number; end: number } | null =>
    run_kind !== null && target_col >= run_start && target_col <= run_end ? { start: run_start, end: run_end } : null;
  for (let at = 0; at < text.length;) {
    const raw = String.fromCodePoint(text.codePointAt(at)!);
    const width = charWidth(raw, col);
    if (width === 0) {
      at += raw.length;
      continue;
    }
    const kind = tokenKind(raw),
      end = col + width - 1;
    if (kind !== "bracket" && kind === run_kind) {
      run_end = end;
    } else {
      const hit = finish();
      if (hit) return hit;
      run_kind = kind;
      run_start = col;
      run_end = end;
    }
    col += width;
    at += raw.length;
  }
  return finish();
}

interface Resolved {
  row: number;
  fold_end: number;
  col: number;
  edge: Autoscroll;
  past_eof: boolean;
}

/** The first body row index (0-based) not covered by a sticky pinned context line. */
export function firstScrollableRow(reader: Reader, h: number, code: boolean): number {
  for (let r = 0; r < h; r++) {
    const hit = reader.at(r, h, code);
    if (!hit || hit.index !== null) return r;
  }
  return 0;
}

function resolve(vp: Viewport, x: number, y: number): Resolved | null {
  const h = Math.max(1, vp.rows - 2),
    shown_rows = vp.reader.shownRows();
  if (shown_rows.length === 0) return null;
  const first = firstScrollableRow(vp.reader, h, vp.code),
    last_visible = Math.min(h - 1, Math.max(0, shown_rows.length - 1 - vp.reader.top)),
    r = y - 1,
    on_pinned = r >= 0 && r < h && vp.reader.at(r, h, vp.code)?.index === null;
  let clamped_r: number,
    edge: Autoscroll = "none",
    past_eof = false;
  if (y <= 0 || on_pinned) {
    clamped_r = Math.min(first, last_visible);
    edge = "up";
  } else if (y > h) {
    clamped_r = last_visible;
    edge = "down";
  } else if (r > last_visible) {
    clamped_r = last_visible;
    past_eof = true;
  } else {
    clamped_r = r;
  }
  const shown = shown_rows[Math.min(shown_rows.length - 1, vp.reader.top + clamped_r)];
  if (!shown) return null;
  const has_bar = vp.reader.scrollbar(h) !== null,
    text_right = vp.cols - (has_bar ? 1 : 0);
  const col = past_eof
    ? Infinity
    : x < vp.text_col
      ? vp.shift
      : x >= text_right
        ? Infinity
        : x - vp.text_col + vp.shift;
  return { row: shown.row, fold_end: shown.to ?? shown.row, col, edge, past_eof };
}

/** Selection gesture state for one hosted file pane: single/double/triple
 * click, line-gutter drag, wheel-during-drag, and Ghostty-policy edge autoscroll. */
export class Gesture {
  private seen = { version: -1, prepended: 0, dropped: 0, restarts: 0, rewinds: 0, seeks: 0 };
  private clicks = 0;
  private click_at = 0;
  private click_x = -1;
  private click_y = -1;
  private click_top = -1;
  private last_dragged = false;

  private active = false;
  private dragged = false;
  private mode: Mode = "cell";
  private anchor: Point | null = null;
  private anchor_fold_end: number | null = null;
  private head: Point | null = null;
  private head_fold_end: number | null = null;

  private autoscroll_dir: Autoscroll = "none";
  private autoscroll_at = Infinity;
  private last_pointer: { x: number; y: number } | null = null;

  get dragging(): boolean {
    return this.active;
  }
  get autoscroll(): Autoscroll {
    return this.autoscroll_dir;
  }
  /** True when a non-empty selection is currently held (active or released). */
  hasSelection(source: Source): boolean {
    this.sync(source);
    return this.range(source) !== null;
  }
  /** Keeps selection endpoints aligned as a tail log prepends or drops rows,
   * and clears the selection if the window jumped or evicted the anchor. */
  sync(source: Source): void {
    const seen = this.seen;
    if (source.version === seen.version) return;
    if (seen.version >= 0 && this.anchor) {
      if (source.restarts !== seen.restarts || source.rewinds !== seen.rewinds || source.seeks !== seen.seeks) {
        this.clear();
      } else {
        const shift = source.prepended - seen.prepended - (source.dropped - seen.dropped);
        if (shift !== 0) {
          this.anchor = { row: this.anchor.row + shift, col: this.anchor.col };
          if (this.anchor_fold_end !== null) this.anchor_fold_end += shift;
          if (this.head) this.head = { row: this.head.row + shift, col: this.head.col };
          if (this.head_fold_end !== null) this.head_fold_end += shift;
        }
        if (this.anchor.row < 0 || this.anchor.row >= source.count) {
          this.clear();
        } else {
          const max = Math.max(0, source.count - 1);
          if (this.anchor_fold_end !== null)
            this.anchor_fold_end = Math.max(this.anchor.row, Math.min(max, this.anchor_fold_end));
          if (this.head) this.head = { row: Math.max(0, Math.min(max, this.head.row)), col: this.head.col };
          if (this.head_fold_end !== null && this.head)
            this.head_fold_end = Math.max(this.head.row, Math.min(max, this.head_fold_end));
        }
      }
    }
    this.seen = {
      version: source.version,
      prepended: source.prepended,
      dropped: source.dropped,
      restarts: source.restarts,
      rewinds: source.rewinds,
      seeks: source.seeks,
    };
  }

  /** Clears selection and stops any active drag or autoscroll. */
  clear(): void {
    this.active = false;
    this.dragged = false;
    this.anchor = null;
    this.anchor_fold_end = null;
    this.head = null;
    this.head_fold_end = null;
    this.autoscroll_dir = "none";
    this.autoscroll_at = Infinity;
    this.last_pointer = null;
    this.clicks = 0;
  }

  /** Stops an active drag/autoscroll without clearing a finished selection. */
  cancelDrag(): void {
    this.active = false;
    this.autoscroll_dir = "none";
    this.autoscroll_at = Infinity;
    this.last_pointer = null;
    this.clicks = 0;
  }

  /** Begins a press at pane cell `(x, y)`. Pass `mode_override = "line"` for
   * line-number gutter clicks. Returns false when `(x, y)` is outside selectable text. */
  press(vp: Viewport, x: number, y: number, now: number, mode_override?: Mode): boolean {
    const h = Math.max(1, vp.rows - 2);
    vp.reader.sync(h);
    this.sync(vp.reader.source);
    if (y < 1 || y > h) return false;
    const hit = vp.reader.at(y - 1, h, vp.code);
    if (!hit || hit.index === null) return false;
    const resolved = resolve(vp, x, y);
    if (!resolved || resolved.past_eof) {
      this.clear();
      return false;
    }
    if (mode_override) {
      this.clicks = 0;
      this.mode = mode_override;
    } else {
      const same =
        !this.last_dragged &&
        this.clicks > 0 &&
        x === this.click_x &&
        y === this.click_y &&
        vp.reader.top === this.click_top &&
        now - this.click_at <= double_click_ms;
      this.clicks = same ? Math.min(this.clicks + 1, 3) : 1;
      this.mode = this.clicks === 3 ? "line" : this.clicks === 2 ? "word" : "cell";
    }
    this.click_at = now;
    this.click_x = x;
    this.click_y = y;
    this.click_top = vp.reader.top;
    this.last_dragged = false;
    this.active = true;
    this.dragged = false;
    this.autoscroll_dir = "none";
    this.autoscroll_at = Infinity;
    this.last_pointer = { x, y };
    this.anchor = { row: resolved.row, col: resolved.col };
    this.anchor_fold_end = resolved.fold_end;
    if (this.mode === "cell") {
      this.head = null;
      this.head_fold_end = null;
    } else if (this.mode === "word") {
      const bounds = wordBounds(vp.reader.source.line(resolved.row), resolved.col);
      if (bounds) {
        this.head = { row: resolved.row, col: resolved.col };
        this.head_fold_end = resolved.fold_end;
        if (vp.reader.following) vp.reader.following = false;
      } else {
        this.head = null;
        this.head_fold_end = null;
      }
    } else {
      this.head = { row: resolved.row, col: Infinity };
      this.head_fold_end = resolved.fold_end;
      if (vp.reader.following) vp.reader.following = false;
    }
    return true;
  }

  /** Extends an active drag to pane cell `(x, y)` and updates Ghostty-policy autoscroll. */
  drag(vp: Viewport, x: number, y: number, now: number): boolean {
    if (!this.active || !this.anchor) return false;
    const h = Math.max(1, vp.rows - 2);
    vp.reader.sync(h);
    this.sync(vp.reader.source);
    if (!this.active || !this.anchor) return false;
    this.last_pointer = { x, y };
    const resolved = resolve(vp, x, y);
    if (!resolved) return false;
    if (
      !this.dragged &&
      (resolved.row !== this.anchor.row || resolved.col !== this.anchor.col || resolved.edge !== "none")
    ) {
      this.dragged = true;
      if (vp.reader.following) vp.reader.following = false;
    }
    if (this.dragged || this.mode !== "cell") {
      this.head = { row: resolved.row, col: resolved.col };
      this.head_fold_end = resolved.fold_end;
    }
    if (resolved.edge !== this.autoscroll_dir) {
      this.autoscroll_dir = resolved.edge;
      this.autoscroll_at = resolved.edge === "none" ? Infinity : now + autoscroll_ms;
    }
    if (vp.reader.source.mode === "tail") {
      const last = Math.max(0, vp.reader.shownRows().length - h);
      if (resolved.edge === "up" && vp.reader.top < h && vp.reader.source.start > 0) void vp.reader.source.earlier();
      else if (resolved.edge === "down" && vp.reader.top >= last - h && !vp.reader.source.atEnd)
        void vp.reader.source.later();
    }
    return true;
  }

  /** Re-resolves the drag endpoint after an external scroll (e.g., mouse wheel mid-drag). */
  afterScroll(vp: Viewport): void {
    if (!this.active || !this.anchor || !this.last_pointer) return;
    const h = Math.max(1, vp.rows - 2);
    vp.reader.sync(h);
    this.sync(vp.reader.source);
    if (!this.active || !this.anchor) return;
    const resolved = resolve(vp, this.last_pointer.x, this.last_pointer.y);
    if (!resolved) return;
    this.dragged = true;
    this.head = { row: resolved.row, col: resolved.col };
    this.head_fold_end = resolved.fold_end;
  }

  /** Advances Ghostty-policy edge autoscroll by 1 row when due. Returns true if scrolled or changed. */
  tick(vp: Viewport, now: number): boolean {
    if (!this.active || this.autoscroll_dir === "none" || !this.last_pointer) return false;
    if (now < this.autoscroll_at) return false;
    const h = Math.max(1, vp.rows - 2);
    vp.reader.sync(h);
    this.sync(vp.reader.source);
    if (!this.active || !this.anchor) {
      this.autoscroll_dir = "none";
      this.autoscroll_at = Infinity;
      return false;
    }
    const delta = this.autoscroll_dir === "up" ? -1 : 1,
      before_top = vp.reader.top,
      before_row = this.head?.row ?? -1,
      before_col = this.head?.col ?? -1;
    vp.reader.scroll(delta, h);
    // Keep a live log paused while a drag selection is still held at the end.
    if (vp.reader.following) vp.reader.following = false;
    this.autoscroll_at = now + autoscroll_ms;
    const resolved = resolve(vp, this.last_pointer.x, this.last_pointer.y);
    if (!resolved) return vp.reader.top !== before_top;
    if (resolved.edge !== this.autoscroll_dir) {
      this.autoscroll_dir = resolved.edge;
      if (resolved.edge === "none") this.autoscroll_at = Infinity;
    }
    this.dragged = true;
    this.head = { row: resolved.row, col: resolved.col };
    this.head_fold_end = resolved.fold_end;
    return vp.reader.top !== before_top || this.head.row !== before_row || this.head.col !== before_col;
  }

  /** Timestamp (`milliTimestamp`) when the next autoscroll tick is due, or `Infinity`. */
  autoscrollDue(vp: Viewport): number {
    if (!this.active || this.autoscroll_dir === "none") return Infinity;
    const h = Math.max(1, vp.rows - 2),
      last = Math.max(0, vp.reader.shownRows().length - h);
    if (this.autoscroll_dir === "up" && vp.reader.top <= 0) return Infinity;
    if (this.autoscroll_dir === "down" && vp.reader.top >= last) return Infinity;
    return this.autoscroll_at;
  }

  /** Finishes an active drag and returns the selected text to copy, or null. */
  release(vp: Viewport): string | null {
    if (!this.active) return null;
    const h = Math.max(1, vp.rows - 2);
    vp.reader.sync(h);
    this.sync(vp.reader.source);
    this.active = false;
    this.autoscroll_dir = "none";
    this.autoscroll_at = Infinity;
    this.last_pointer = null;
    if (this.dragged) {
      this.last_dragged = true;
      this.clicks = 0;
    }
    const r = this.range(vp.reader.source);
    return r ? extractText(vp.reader.source, r) : null;
  }

  /** Copies the currently held selection text (e.g. for `y` or `Ctrl+C`), or null. */
  selectedText(source: Source): string | null {
    this.sync(source);
    const r = this.range(source);
    return r ? extractText(source, r) : null;
  }

  /** The normalized selection range in document space, or null. */
  range(source: Source): Range | null {
    if (!this.anchor || !this.head || source.count === 0) return null;
    const max = source.count - 1,
      a_row = Math.max(0, Math.min(max, this.anchor.row)),
      h_row = Math.max(0, Math.min(max, this.head.row));
    if (this.mode === "line") {
      const a_end = Math.max(a_row, Math.min(max, this.anchor_fold_end ?? a_row)),
        h_end = Math.max(h_row, Math.min(max, this.head_fold_end ?? h_row));
      return {
        from: { row: Math.min(a_row, h_row), col: 0 },
        to: { row: Math.max(a_end, h_end), col: Infinity },
        mode: "line",
      };
    }
    if (this.mode === "word") {
      const a_line = source.line(a_row),
        a_word = wordBounds(a_line, this.anchor.col),
        h_line = source.line(h_row),
        h_word = wordBounds(h_line, this.head.col);
      if (a_row === h_row && this.anchor.col === this.head.col) {
        if (!a_word) return null;
        return { from: { row: a_row, col: a_word.start }, to: { row: a_row, col: a_word.end }, mode: "word" };
      }
      const before = h_row < a_row || (h_row === a_row && this.head.col < this.anchor.col);
      if (before) {
        const from_col = h_word ? h_word.start : Math.min(this.head.col, lineDisplayWidth(h_line)),
          to_col = a_word ? a_word.end : Infinity;
        return { from: { row: h_row, col: from_col }, to: { row: a_row, col: to_col }, mode: "word" };
      }
      const from_col = a_word ? a_word.start : Math.min(this.anchor.col, lineDisplayWidth(a_line)),
        to_col = h_word ? h_word.end : Infinity;
      return { from: { row: a_row, col: from_col }, to: { row: h_row, col: to_col }, mode: "word" };
    }
    const forward = a_row < h_row || (a_row === h_row && this.anchor.col <= this.head.col);
    const a = { row: a_row, col: this.anchor.col },
      b = { row: h_row, col: this.head.col };
    return forward ? { from: a, to: b, mode: "cell" } : { from: b, to: a, mode: "cell" };
  }

  /** Line/character count summary for the footer while a selection is active. */
  summary(source: Source): Summary | null {
    this.sync(source);
    const r = this.range(source);
    if (!r) return null;
    const lines = r.to.row - r.from.row + 1,
      from_line = source.number(r.from.row),
      to_line = source.number(r.to.row),
      chars = lines === 1 ? extractLine(source.line(r.from.row), r.from.col, r.to.col).length : null;
    return { from_line, to_line, lines, chars };
  }

  /** Highlights visible cells covered by the current selection on `c`. */
  paint(c: Canvas, vp: Viewport): void {
    this.sync(vp.reader.source);
    const r = this.range(vp.reader.source);
    if (!r) return;
    const h = Math.max(1, vp.rows - 2),
      shown_rows = vp.reader.shownRows(),
      pinned = vp.reader.pinned(h, vp.code),
      has_bar = vp.reader.scrollbar(h) !== null,
      text_x = vp.text_col,
      text_end = vp.cols - (has_bar ? 1 : 0),
      colors = palette.colors;
    if (text_x >= text_end) return;
    for (let row_i = 0; row_i < h && 1 + row_i < c.h; row_i++) {
      if (row_i < pinned.length && pinned[row_i] !== shown_rows[vp.reader.top + row_i]?.row) continue;
      const shown = shown_rows[vp.reader.top + row_i];
      if (!shown) break;
      const row_start = shown.row,
        row_end = shown.to ?? shown.row;
      if (row_end < r.from.row || row_start > r.to.row) continue;
      const col_lo = row_start <= r.from.row && r.from.row <= row_end ? r.from.col : 0,
        col_hi = row_start <= r.to.row && r.to.row <= row_end ? r.to.col : Infinity;
      let sx_lo = Math.max(text_x, text_x + (col_lo - vp.shift)),
        sx_hi = col_hi === Infinity ? text_end - 1 : Math.min(text_end - 1, text_x + (col_hi - vp.shift));
      if (sx_lo > sx_hi) continue;
      const line_cells = c.cells[1 + row_i];
      if (sx_lo > text_x && line_cells[sx_lo]?.ch === "") sx_lo--;
      if (sx_hi + 1 < text_end && line_cells[sx_hi + 1]?.ch === "") sx_hi++;
      for (let cx = sx_lo; cx <= sx_hi; cx++)
        Object.assign(line_cells[cx], { fg: colors.strong, bg: palette.selection_bg });
    }
  }
}
