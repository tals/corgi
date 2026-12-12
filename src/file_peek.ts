//! The file peek: a card under a file's name in a pane, once the pointer has
//! rested on the name as long as a link's card waits. It shows the line the text named in the
//! middle of what's around it, or a log's newest lines as they come. The
//! wheel scrolls it, and a click opens the file in a pane of its own. The
//! file is read while the pointer waits, so the card opens filled. A line
//! deep in a large file isn't scanned for until asked: the card says how
//! large the file is, a row starts the scan, and its progress shows.
import { basename, dirname } from "node:path";
import { Canvas } from "./canvas";
import * as errors from "./errors";
import * as fileAccess from "./file_access";
import type * as fileRef from "./file_ref";
import { Source } from "./file_source";
import { Reader } from "./file_view";
import * as i18n from "./i18n";
import { Rect } from "./layout";
import type * as lineIndex from "./line_index";
import * as palette from "./palette";
import { directoryLabel, displayWidth, shortPath, type Writer } from "./text";

/** The lines a peek shows. */
export const rows = 11;
/** The lines a peek shows while the pointer hovers over it. */
export const expanded_rows = rows * 2;
const min_rows = 3;
const min_width = 32;
const max_width = 88;
/** Lines one wheel step moves. */
export const wheel_lines = 3;
/** Rows the ask about a far line, or the scan's progress, take from the body. */
export const banner_rows = 3;
/** How long the hover expand/collapse braille reveal runs. */
export const expand_duration_ms = 220;
/** Frame interval while the peek animates. */
export const frame_ms = 16;

export function size(bytes: number): string {
  if (bytes >= 1 << 30) return `${(bytes / (1 << 30)).toFixed(2)} GB`;
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
/** A count with its thousands apart, as a line number deep in a file reads. */
export const thousands = (n: number) => n.toLocaleString("en-US");
/** How a scan for line `n` is going, for a header. */
export function progressLabel(n: number, p: lineIndex.Progress): string {
  const line = thousands(n),
    done = size(p.scanned),
    total = size(p.size),
    lines = thousands(p.lines);
  return i18n.t`Finding line ${line}… ${done} of ${total} · ${lines} lines`;
}
/** What a click on the peek's body row means. */
export type Hit = { kind: "find" } | { kind: "line"; line: number | null };
/** Extra rows added above and below the base card while hovered, keeping visible lines stationary. */
export interface Expansion {
  grow_up: number;
  grow_down: number;
}
/** An in-progress expand or collapse animation: a moved title materializes in place via braille
 * dust while newly revealed code rows append and brighten as an outward wave reaches them. */
export interface ExpandAnim {
  started: number;
  opening: boolean;
  /** Normalized animation progress in [0, 1], advanced by `step`. */
  progress: number;
  /** Discrete dust shimmer tick, advanced by `step`. */
  tick: number;
}

const peekKey = (path: string, ref: fileRef.Ref) =>
  `${path}:${ref.line ?? ""}:${ref.end_line ?? ""}:${ref.column ?? ""}`;

export class Peek {
  reader: Reader | null = null;
  error: string | null = null;
  /** Extra rows currently shown above and below the base card, or null unexpanded. */
  expansion: Expansion | null = null;
  /** Active expand/collapse animation, or null when settled. */
  anim: ExpandAnim | null = null;
  readonly key: string;
  get expanded(): boolean {
    return this.anim ? this.anim.opening : this.expansion !== null;
  }
  /** The read that fills it, for tests to wait on. */
  readonly opened: Promise<void>;
  private closed = false;
  /** Stops a read the pointer left before it was done, such as a scan to a deep line. */
  private abort = new AbortController();
  constructor(
    readonly path: string,
    readonly ref: fileRef.Ref,
    wake: () => void,
    readonly files: fileAccess.Files = fileAccess.here,
    /** The most scanned for the line before the card asks first. */
    budget = fileAccess.ask_after,
    found?: fileAccess.Found | Promise<fileAccess.Found | null>,
  ) {
    this.key = peekKey(path, ref);
    const opts = { line: ref.line, budget, changed: wake, signal: this.abort.signal, files, found };
    this.opened = Source.open(path, opts).then(
      source => {
        if (this.closed) return void source.close();
        this.reader = new Reader(source, ref.line, ref.column, ref.end_line);
        wake();
      },
      error => {
        if (this.closed) return;
        this.error = errors.name(error) ?? "ReadFailed";
        wake();
      },
    );
  }
  close(): void {
    this.closed = true;
    this.abort.abort();
    void this.reader?.source.close();
  }
  /** Rows at the top of the body that ask about a far line, or show the scan for it. */
  get banner(): number {
    const s = this.reader?.source;
    return s && (s.far !== null || s.scan !== null) ? banner_rows : 0;
  }
  /** The rows left for the file's lines. */
  get body(): number {
    return rows - this.banner;
  }
  /** What row `r` of the card's body holds: the row that starts the scan, or a line, pinned or not. */
  hit(r: number, total = rows): Hit | null {
    const reader = this.reader;
    if (!reader) return null;
    const banner = this.banner;
    if (r < banner) return r === 1 && reader.source.far !== null ? { kind: "find" } : null;
    const found = reader.at(r - banner, total - banner, true);
    return found ? { kind: "line", line: reader.source.number(found.row) } : null;
  }
  /** The file's line at row `r` of the card's body, pinned or not. */
  lineAt(r: number, total = rows): number | null {
    const hit = this.hit(r, total);
    return hit?.kind === "line" ? hit.line : null;
  }
  /** Scans on for the far line the card asked about. */
  find(): void {
    void this.reader?.source.find();
  }
}
/** The one peek a viewer prepares or shows. */
export class Peeks {
  current: Peek | null = null;
  constructor(private wake: () => void) {}
  /** The peek at `path` and `ref`'s line among `files`, read now when it's new. */
  get(
    path: string,
    ref: fileRef.Ref,
    files: fileAccess.Files = fileAccess.here,
    found?: () => fileAccess.Found | Promise<fileAccess.Found | null> | undefined,
  ): Peek {
    const key = peekKey(path, ref);
    if (this.current?.key === key && this.current.files === files) return this.current;
    this.current?.close();
    return (this.current = new Peek(path, ref, this.wake, files, fileAccess.ask_after, found?.()));
  }
  clear(): void {
    this.current?.close();
    this.current = null;
  }
}
/** The body rows a card of `rect` holds, between its header and bottom border. */
export const bodyRows = (rect: Rect): number => Math.max(0, rect.h - 3);
/** The card placed diagonally off `anchor` (neither covering `anchor.x` nor `anchor.y`
 * when space permits). When `expansion` is set, grows away from `anchor.y` within the screen. */
export function geometry(
  width: number,
  height: number,
  anchor: { x: number; y: number },
  expansion: Expansion | null = null,
): Rect | null {
  if (width < min_width + 2 || height < min_rows + 4) return null;
  const right_room = Math.max(0, width - (anchor.x + 1)),
    left_room = Math.max(0, anchor.x);
  let x: number, w: number;
  if (right_room >= min_width && (right_room >= max_width || right_room >= left_room)) {
    w = Math.min(max_width, right_room);
    x = anchor.x + 1;
  } else if (left_room >= min_width) {
    w = Math.min(max_width, left_room);
    x = anchor.x - w;
  } else {
    w = Math.min(max_width, width - 2);
    if (w < min_width) return null;
    x = Math.max(0, Math.min(anchor.x + 1, width - w));
  }
  const room_below = Math.max(0, height - (anchor.y + 1)),
    room_above = Math.max(0, anchor.y),
    below = room_below >= rows + 3 || room_below >= room_above,
    side = below ? room_below : room_above;
  if (side < min_rows + 3) return null;
  const base_h = Math.min(rows + 3, side),
    base_y = below ? anchor.y + 1 : anchor.y - base_h;
  if (!expansion) return new Rect(x, base_y, w, base_h);
  const grow_up = Math.min(expansion.grow_up, base_y),
    grow_down = Math.min(expansion.grow_down, Math.max(0, height - (base_y + base_h)));
  return new Rect(x, base_y - grow_up, w, base_h + grow_up + grow_down);
}
/** Grows `peek` symmetrically above and below until hitting a screen or file edge,
 * spilling any remaining growth to the other side, without moving any visible line.
 * When `now` is given, places the card at its final rect immediately so a moved title
 * materializes in place via braille dust while outer code rows append and brighten with the wave. */
export function expand(
  peek: Peek,
  width: number,
  height: number,
  anchor: { x: number; y: number },
  now?: number,
): Rect | null {
  const base = geometry(width, height, anchor);
  if (!base) return null;
  const reader = peek.reader;
  if (!reader) return base;
  if (peek.expansion) {
    if (now !== undefined && peek.anim && !peek.anim.opening) {
      const progress = Math.max(0, 1 - peek.anim.progress);
      peek.anim = {
        started: now - progress * expand_duration_ms,
        opening: true,
        progress,
        tick: peek.anim.tick,
      };
    } else if (now === undefined) {
      peek.anim = null;
    }
    return geometry(width, height, anchor, peek.expansion);
  }
  const base_rows = bodyRows(base),
    old_body = Math.max(1, base_rows - peek.banner);
  reader.sync(old_body);
  const rows_shown = reader.shownRows(),
    old_top = reader.top,
    total = rows_shown.length,
    old_pins = reader.pinned(old_body, true),
    has_pinned = old_pins.some((row, i) => row !== rows_shown[old_top + i]?.row),
    avail_above = has_pinned ? 0 : old_top,
    avail_below = Math.max(0, total - (old_top + old_body)),
    cap_up = Math.min(base.y, avail_above),
    cap_down = Math.min(Math.max(0, height - (base.y + base.h)), avail_below),
    extra = Math.max(0, Math.min(expanded_rows - base_rows, height - base.h)),
    below = base.y >= anchor.y + 1,
    half_up = below ? Math.floor(extra / 2) : Math.ceil(extra / 2),
    half_down = extra - half_up;
  let grow_up = Math.min(half_up, cap_up),
    grow_down = Math.min(half_down, cap_down);
  const rem = extra - grow_up - grow_down;
  if (rem > 0) {
    const more_up = Math.min(rem, cap_up - grow_up);
    grow_up += more_up;
    grow_down += Math.min(rem - more_up, cap_down - grow_down);
  }
  const preserves = (up: number, down: number): boolean => {
    const next_body = old_body + up + down;
    reader.top = old_top - up;
    const next_pins = reader.pinned(next_body, true);
    let ok = true;
    for (let r = 0; r < old_body; r++) {
      const was =
        r < old_pins.length && old_pins[r] !== rows_shown[old_top + r]?.row
          ? old_pins[r]
          : rows_shown[old_top + r]?.row;
      const nr = r + up,
        now_row =
          nr < next_pins.length && next_pins[nr] !== rows_shown[reader.top + nr]?.row
            ? next_pins[nr]
            : rows_shown[reader.top + nr]?.row;
      if (was !== now_row) {
        ok = false;
        break;
      }
    }
    reader.top = old_top;
    return ok;
  };
  if (grow_up > 0 && !preserves(grow_up, grow_down)) {
    grow_up = 0;
    grow_down = Math.min(extra, cap_down);
  }
  if (grow_up === 0 && grow_down > 0 && !preserves(0, grow_down)) {
    const limit = old_body < 6 ? 5 : 9;
    grow_down = Math.max(0, Math.min(grow_down, limit - old_body));
  }
  peek.expansion = { grow_up, grow_down };
  if (grow_up > 0 && !reader.following) reader.top = Math.max(0, old_top - grow_up);
  reader.sync(old_body + grow_up + grow_down);
  peek.anim =
    now !== undefined && (grow_up > 0 || grow_down > 0) ? { started: now, opening: true, progress: 0, tick: 0 } : null;
  return new Rect(base.x, base.y - grow_up, base.w, base.h + grow_up + grow_down);
}
/** Collapses an expanded peek back to its base height without moving visible lines.
 * When `now` is given, crumbles a moved title and fades outer rows back inward before shrinking. */
export function collapse(peek: Peek, base_rows = rows, now?: number): void {
  const exp = peek.expansion;
  if (!exp) return;
  if (now !== undefined && (exp.grow_up > 0 || exp.grow_down > 0)) {
    const progress = peek.anim?.opening ? Math.max(0, 1 - peek.anim.progress) : 0;
    peek.anim = {
      started: now - progress * expand_duration_ms,
      opening: false,
      progress,
      tick: peek.anim?.tick ?? 0,
    };
    return;
  }
  peek.anim = null;
  peek.expansion = null;
  const reader = peek.reader;
  if (!reader) return;
  if (exp.grow_up > 0 && !reader.following) reader.top += exp.grow_up;
  reader.sync(Math.max(1, base_rows - peek.banner));
}
/** Advances an active expand/collapse animation to `now`.
 * Returns true while more animation frames are needed. */
export function step(peek: Peek, now: number, base_rows = rows): boolean {
  const anim = peek.anim;
  if (!anim) return false;
  const elapsed = Math.max(0, now - anim.started),
    p = Math.min(1, elapsed / expand_duration_ms);
  anim.progress = p;
  anim.tick = Math.floor(elapsed / 32);
  if (p >= 1) {
    if (!anim.opening) collapse(peek, base_rows);
    else peek.anim = null;
    return false;
  }
  return true;
}
/** The body row under `x`, `y`, or null off the body. */
export function bodyRow(rect: Rect, x: number, y: number): number | null {
  const r = y - rect.y - 2;
  return x > rect.x && x < rect.x + rect.w - 1 && r >= 0 && r < bodyRows(rect) ? r : null;
}
export function wheel(peek: Peek, up: boolean, total = rows): void {
  peek.reader?.scroll(up ? -wheel_lines : wheel_lines, total - peek.banner);
}
export function draw(w: Writer, rect: Rect, peek: Peek, pointer: { x: number; y: number } | null): void {
  const colors = palette.colors,
    c = new Canvas(rect.x, rect.y, rect.w, rect.h),
    bg = colors.surface,
    reader = peek.reader,
    total = bodyRows(rect);
  for (let r = 0; r < rect.h; r++) c.fill(r, bg);
  const edge = (r: number, left: string, right: string) => {
    c.put(0, r, left, colors.line, bg);
    for (let x = 1; x < rect.w - 1; x++) c.put(x, r, r === 0 || r === rect.h - 1 ? "─" : " ", colors.line, bg);
    c.put(rect.w - 1, r, right, colors.line, bg);
  };
  edge(0, "╭", "╮");
  for (let r = 1; r < rect.h - 1; r++) edge(r, "│", "│");
  edge(rect.h - 1, "╰", "╯");
  reader?.sync(total - peek.banner);
  // The name and the line or range, the folder, then what it holds and whether it's live.
  const line =
    peek.ref.line !== null
      ? peek.ref.end_line !== null
        ? `:${peek.ref.line}-${peek.ref.end_line}`
        : `:${peek.ref.line}`
      : "";
  const meta = reader ? metadata(reader) : [];
  const meta_w = meta.reduce((n, [text]) => n + displayWidth(text), 0);
  let x = c.text(2, 1, basename(peek.path) + line, colors.strong, bg, true, rect.w - 4);
  const room = rect.w - 5 - meta_w - x;
  x = c.text(x + 2, 1, shortPath(directoryLabel(dirname(peek.path)), room), colors.muted, bg, false, room);
  let mx = rect.w - 2 - meta_w;
  for (const [text, color, bold] of meta) mx = c.text(mx, 1, text, color, bg, bold);
  const failure = peek.error;
  if (failure !== null) c.text(2, 2, i18n.t`Can't read it: ${failure}`, colors.hot, bg, false, rect.w - 4);
  else if (!reader) c.text(2, 2, i18n.t`Reading…`, colors.muted, bg, false, rect.w - 4);
  else {
    const hover = pointer ? bodyRow(rect, pointer.x, pointer.y) : null,
      banner = peek.banner;
    if (banner > 0) drawBanner(c, 2, rect.w, reader.source, hover === 1, bg);
    reader.draw(c, 1, 2 + banner, rect.w - 2, total - banner, {
      bg,
      hover: hover === null ? null : hover - banner,
      context: true,
      scrollbar: true,
    });
  }
  const hint = !reader
    ? ""
    : reader.source.mode === "tail" && !reader.following
      ? i18n.t` click to open · scroll to the end to follow `
      : reader.source.mode === "tail"
        ? i18n.t` click to open · scroll up to pause `
        : i18n.t` click to open · scroll `;
  if (hint) c.text(2, rect.h - 1, hint, colors.faint, bg, false, rect.w - 4);
  if (reader && peek.anim && peek.expansion)
    applyReveal(c, 2 + peek.banner, total - peek.banner, bg, peek.expansion, peek.anim);
  c.flush(w);
}
const dot_orders = [
  [0, 5, 2, 7, 1, 4, 6, 3],
  [3, 6, 1, 4, 7, 2, 5, 0],
  [2, 7, 4, 0, 6, 3, 1, 5],
  [5, 1, 6, 3, 0, 7, 2, 4],
  [7, 2, 0, 5, 3, 6, 4, 1],
  [4, 0, 7, 2, 5, 1, 3, 6],
  [1, 6, 3, 4, 2, 0, 7, 5],
  [6, 3, 5, 1, 4, 2, 0, 7],
  [0, 3, 6, 1, 7, 4, 2, 5],
  [4, 7, 1, 6, 0, 5, 3, 2],
  [2, 5, 0, 7, 3, 1, 6, 4],
  [6, 1, 4, 2, 5, 7, 0, 3],
  [1, 4, 7, 0, 6, 2, 5, 3],
  [5, 2, 3, 6, 1, 0, 4, 7],
  [3, 0, 5, 4, 7, 6, 1, 2],
  [7, 6, 2, 3, 0, 1, 5, 4],
] as const;
const braille = (bits: number) => String.fromCharCode(0x2800 + bits);
function cellHash(a: number, b: number, c: number): number {
  let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function dustBits(col: number, row: number, n: number, salt: number): number {
  const order = dot_orders[Math.floor(cellHash(col, row, salt) * dot_orders.length)];
  const count = Math.max(1, Math.min(8, Math.round(n)));
  let bits = 0;
  for (let i = 0; i < count; i++) bits |= 1 << order[i];
  return bits;
}
/** Appends and brightens outer code rows as a smooth wave sweeps outward (or pulls back in),
 * while materializing a moved title bar directly at its final row via braille dust. */
function applyReveal(
  c: Canvas,
  body_y: number,
  body_h: number,
  bg: palette.Rgb,
  exp: Expansion,
  anim: ExpandAnim,
): void {
  const colors = palette.colors,
    p = anim.progress,
    tick = anim.tick,
    grow_up = Math.min(exp.grow_up, body_h),
    grow_down = Math.min(exp.grow_down, Math.max(0, body_h - grow_up)),
    base_end = body_h - grow_down,
    max_side = Math.max(1, grow_up, grow_down),
    t = 1 - (1 - p) * (1 - p),
    ramp = 2.5,
    wave = (anim.opening ? t : 1 - t) * (max_side + ramp);
  // Newly revealed code rows stay blank until the wave reaches them, then brighten smoothly (no braille noise).
  const waveRow = (cy: number, dist: number) => {
    const row = c.cells[cy];
    if (!row) return;
    const lead = wave - dist;
    if (lead >= ramp) return;
    const hidden = lead <= 0;
    const u = hidden ? 0 : lead / ramp;
    const bright = Math.round((0.15 + 0.85 * u * (2 - u)) * 100);
    for (let cx = 1; cx < c.w - 1; cx++) {
      const cell = row[cx];
      if (!cell || cell.ch === "") continue;
      if (cx === c.w - 2 && cell.ch === "┃") continue;
      if (hidden) {
        cell.ch = " ";
        cell.fg = colors.line;
        cell.bg = bg;
        cell.bold = false;
        if (cx + 1 < c.w - 1 && row[cx + 1]?.ch === "") row[cx + 1].ch = " ";
      } else {
        cell.fg = palette.mix(bg, cell.fg, bright);
        if (cell.bg && cell.bg !== bg) cell.bg = palette.mix(bg, cell.bg, bright);
      }
    }
  };
  for (let r = 0; r < grow_up; r++) waveRow(body_y + r, grow_up - 1 - r);
  for (let r = base_end; r < body_h; r++) waveRow(body_y + r, r - base_end);
  // Only the title bar uses the Omarchy-style braille dust sweep, directly at its final row.
  if (grow_up === 0) return;
  const header = c.cells[1];
  if (!header) return;
  const inner_w = Math.max(1, c.w - 2);
  for (let cx = 1; cx < c.w - 1; cx++) {
    const cell = header[cx];
    if (!cell || cell.ch === "") continue;
    const col = cx - 1,
      pos = (anim.opening ? col : inner_w - 1 - col) / Math.max(1, inner_w - 1),
      local = (p - pos * 0.55 - cellHash(col, 7, 1) * 0.08) / 0.37;
    const wide = cx + 1 < c.w - 1 && header[cx + 1]?.ch === "";
    const set = (ch: string, fg: palette.Rgb) => {
      cell.ch = ch;
      cell.fg = fg;
      cell.bold = false;
      if (wide) header[cx + 1].ch = " ";
    };
    if (anim.opening) {
      if (local >= 1) continue;
      if (cell.ch === " ") {
        if (local > 0.2 && local < 0.55 && cellHash(col, tick, 3) < 0.16)
          set(braille(dustBits(col + tick, 1, 1, 4)), colors.line);
      } else if (local < 0.2) {
        if (cellHash(col, tick, 5) < 0.45)
          set(braille(dustBits(col + tick, 1, 1 + cellHash(col, tick, 6) * 1.5, 7)), colors.line);
        else set(" ", colors.line);
      } else if (local < 0.85) {
        set(
          braille(dustBits(col, 1, 1 + ((local - 0.2) / 0.65) * 7, 9)),
          local < 0.55 ? colors.faint : palette.mix(colors.muted, cell.fg, 50),
        );
      } else {
        cell.fg = palette.mix(colors.muted, cell.fg, 75);
      }
    } else {
      if (local <= 0) continue;
      if (cell.ch === " ") {
        if (local > 0.2 && local < 0.55 && cellHash(col, tick, 3) < 0.16)
          set(braille(dustBits(col + tick, 1, 1, 4)), colors.line);
      } else if (local < 0.5) {
        set(braille(dustBits(col, 1, 7 * (1 - local / 0.5) + 1, 2)), local < 0.22 ? colors.muted : colors.faint);
      } else if (local < 0.85) {
        if (cellHash(col, tick, 5) < 0.45)
          set(braille(dustBits(col + tick, 1, 1 + cellHash(col, tick, 6) * 1.5, 7)), colors.line);
        else set(" ", colors.line);
      } else {
        set(" ", colors.line);
      }
    }
  }
}
/** The ask about a far line, with the row that starts its scan, or how the scan is going. */
function drawBanner(c: Canvas, y: number, w: number, s: Source, hovered: boolean, bg: palette.Rgb): void {
  const colors = palette.colors,
    far = s.far,
    scan = s.scan;
  if (far !== null) {
    const total = size(s.size),
      line = thousands(far.line);
    c.text(2, y, i18n.t`This file is ${total}. Finding line ${line} may take a while.`, colors.muted, bg, false, w - 4);
    const row_bg = hovered ? palette.mix(bg, colors.selected, 50) : bg;
    c.fill(y + 1, row_bg, 1, w - 1);
    c.text(2, y + 1, i18n.t`▸ Find line ${line}`, colors.accent, row_bg, true, w - 4);
  } else if (scan !== null && s.seeking !== null) {
    c.text(2, y, progressLabel(s.seeking, scan), colors.text, bg, false, w - 4);
    const width = w - 4,
      done = scan.size > 0 ? Math.min(width, Math.round((width * scan.scanned) / scan.size)) : 0;
    for (let i = 0; i < width; i++)
      c.put(2 + i, y + 1, i < done ? "━" : "─", i < done ? colors.accent : colors.line, bg);
  }
}
function metadata(reader: Reader): [string, palette.Rgb, boolean][] {
  const colors = palette.colors,
    s = reader.source,
    bytes = size(s.size),
    failure = s.error;
  if (failure !== null) return [[i18n.t`Can't read it: ${failure}`, colors.hot, false]];
  if (s.mode === "code") {
    const count = s.lines.length;
    return [[i18n.t`${count} lines · ${bytes}`, colors.faint, false]];
  }
  const fresh = reader.fresh;
  const live: [string, palette.Rgb, boolean][] = reader.following
    ? [[i18n.t`● live`, colors.accent, true]]
    : [[i18n.t`‖ paused`, colors.muted, false]];
  if (!reader.following && fresh > 0) live.push([i18n.t` · ${fresh} new`, colors.accent, false]);
  return [[`${bytes}  `, colors.faint, false], ...live];
}
