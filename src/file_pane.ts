//! `corgi __view PATH [--line N] [--end-line N] [--column N]`: a file in a pane
//! of its own, which clicking a file's name in a pane opens. It reads as the
//! peek does, at full height: code with its folds, or a log from its end,
//! following as it grows. `e` hands the file to $VISUAL or $EDITOR at the line
//! shown and comes back after; `q` closes the pane.
//!
//! In a Corgi pane the process also names the file to the daemon
//! (`pane.view`), and each viewer reads the file itself (`Panes`) and draws
//! it where the pane is, so scrolling another computer's file waits on no
//! round trip. Such a viewer tells the process to stop drawing; the process
//! stays for what belongs where the file is: it runs the editor, and ends
//! when a viewer asks. A viewer too old to draw the file sees the process's
//! own drawing, and its keys work as they did.
import { basename, dirname, resolve } from "node:path";
import { Canvas } from "./canvas";
import { milliTimestamp } from "./clock";
import * as errors from "./errors";
import * as fileAccess from "./file_access";
import { progressLabel, size } from "./file_peek";
import * as fileSelection from "./file_selection";
import { Source } from "./file_source";
import { type FoldPill, Reader } from "./file_view";
import * as i18n from "./i18n";
import type { FileView } from "./mirror";
import * as os from "./os";
import * as palette from "./palette";
import * as rpc from "./rpc";
import * as terminalInput from "./terminal_input";
import { directoryLabel, displayWidth, shortPath, Writer } from "./text";

export type PointerShape = "default" | "pointer" | "grab" | "grabbing" | "text";
export { autoscroll_ms } from "./file_selection";

export interface Args {
  path: string;
  line: number | null;
  end_line: number | null;
  column: number | null;
}
const validEndLine = (line: number | null, end: number | null): number | null =>
  line !== null && end !== null && end > line ? end : null;
export function parseArgs(argv: string[]): Args | null {
  let path: string | null = null,
    line: number | null = null,
    end_line: number | null = null,
    column: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--line" || arg === "--end-line" || arg === "--column") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) return null;
      if (arg === "--line") line = n;
      else if (arg === "--end-line") end_line = n;
      else column = n;
    } else if (path === null && !arg.startsWith("--")) path = arg;
    else return null;
  }
  return path === null ? null : { path: resolve(path), line, end_line: validEndLine(line, end_line), column };
}
/** How an editor opens `path` at `line`. The shell runs the setting, as git
 * runs $EDITOR, so its quotes mean what they do there. Most editors take
 * `+line`; these take `path:line`. */
export function editorCommand(editor: string, path: string, line: number | null): string[] {
  const command = editor.trim() || "vi",
    first = /^(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(command),
    name = basename(first?.[1] ?? first?.[2] ?? first?.[3] ?? "");
  const args =
    line === null
      ? [path]
      : /^(?:code|code-insiders|codium|cursor|windsurf)$/.test(name)
        ? ["-g", `${path}:${line}`]
        : /^(?:zed|subl|hx|helix)$/.test(name)
          ? [`${path}:${line}`]
          : [`+${line}`, path];
  return ["/bin/sh", "-c", `${command} "$@"`, command, ...args];
}

export type Key =
  | "quit"
  | "down"
  | "up"
  | "page_down"
  | "page_up"
  | "half_down"
  | "half_up"
  | "top"
  | "end"
  | "left"
  | "right"
  | "shift_reset"
  | "follow"
  | "fold"
  | "fold_all"
  | "copy"
  | "edit";
const keys: Record<string, Key> = {
  q: "quit",
  "\x1b": "quit",
  "\x03": "quit",
  j: "down",
  "\x1b[B": "down",
  "\x1bOB": "down",
  "\r": "down",
  k: "up",
  "\x1b[A": "up",
  "\x1bOA": "up",
  " ": "page_down",
  f: "page_down",
  "\x06": "page_down",
  "\x1b[6~": "page_down",
  b: "page_up",
  "\x02": "page_up",
  "\x1b[5~": "page_up",
  d: "half_down",
  "\x04": "half_down",
  u: "half_up",
  "\x15": "half_up",
  g: "top",
  "<": "top",
  "\x1b[H": "top",
  "\x1bOH": "top",
  "\x1b[1~": "top",
  G: "end",
  ">": "end",
  "\x1b[F": "end",
  "\x1bOF": "end",
  "\x1b[4~": "end",
  h: "left",
  "\x1b[D": "left",
  "\x1bOD": "left",
  l: "right",
  "\x1b[C": "right",
  "\x1bOC": "right",
  "0": "shift_reset",
  F: "follow",
  z: "fold",
  Z: "fold_all",
  y: "copy",
  e: "edit",
  v: "edit",
};
export type Input = { key: Key } | { mouse: terminalInput.Mouse };
/** The keys and mouse reports in what `terminal_input` framed: typed text
 * comes as one run, a key or a sequence whole. */
export function input(events: terminalInput.Input[]): Input[] {
  const out: Input[] = [];
  for (const event of events) {
    if (event.kind === "mouse") {
      out.push({ mouse: event.mouse });
      continue;
    }
    const text = Buffer.from(event.bytes).toString("latin1");
    for (const part of event.kind === "text" ? text : [text]) {
      const key = keys[part];
      if (key) out.push({ key });
    }
  }
  return out;
}

const shift_step = 8;
const wheel_shift_step = 4;
interface FooterShortcut {
  chord: string;
  label: string;
  key: Key;
  second?: Key;
}
interface FooterItem {
  from: number;
  to: number;
  key: Key;
  second?: Key;
}
interface MetaPart {
  text: string;
  color: palette.Rgb;
  bold: boolean;
  clickable?: boolean;
}
export class View {
  /** The body row under the pointer, from 0. */
  hover: number | null = null;
  /** The pane column and row under the pointer. */
  hover_x: number | null = null;
  hover_y: number | null = null;
  shift = 0;
  /** Transient error from a failed file switch, cleared on the next input. */
  error: string | null = null;
  private last_cols = 80;
  private scrollbar_drag: { grab: number } | null = null;
  private fold_pills = new Map<number, FoldPill>();
  private follow_badge: { from: number; to: number } | null = null;
  private footer_items: FooterItem[] = [];
  private footer_press: FooterItem | null = null;
  private pin_press: { row: number; y: number } | null = null;
  private follow_press = false;
  constructor(
    readonly reader: Reader,
    readonly line: number | null,
  ) {}
  /** The rows the file shows in: all but the header and the keys. */
  static body(rows: number): number {
    return Math.max(1, rows - 2);
  }
  get isCode(): boolean {
    return this.reader.source.mode === "code";
  }
  get draggingScrollbar(): boolean {
    return this.scrollbar_drag !== null;
  }
  /** Scrolls horizontally by `delta` columns, clamped to the widest visible line. */
  scrollHorizontal(delta: number, rows: number, cols = this.last_cols): void {
    if (delta <= 0) {
      this.shift = Math.max(0, this.shift + delta);
      return;
    }
    const h = View.body(rows),
      bar = this.reader.scrollbar(h) !== null ? 1 : 0,
      text_w = Math.max(1, cols - bar - this.textColumn),
      target = this.shift + delta,
      max_width = this.reader.maxVisibleWidth(h, this.isCode, target + text_w),
      max_shift = Math.max(this.shift, Math.max(0, max_width - text_w + 4));
    this.shift = Math.min(max_shift, target);
  }
  /** Applies `key` in a `rows` tall pane; "quit" and "edit" are the caller's. */
  key(key: Key, rows: number, cols = this.last_cols): void {
    this.error = null;
    const r = this.reader,
      h = View.body(rows);
    switch (key) {
      case "down":
        return r.scroll(1, h);
      case "up":
        return r.scroll(-1, h);
      case "page_down":
        return r.scroll(h - 1, h);
      case "page_up":
        return r.scroll(-(h - 1), h);
      case "half_down":
        return r.scroll(h >> 1, h);
      case "half_up":
        return r.scroll(-(h >> 1), h);
      case "top":
        return r.home();
      case "end":
        if (r.source.mode === "tail") return r.follow(true);
        r.top = r.shownRows().length;
        return r.scroll(0, h);
      case "left":
        return this.scrollHorizontal(-shift_step, rows, cols);
      case "right":
        return this.scrollHorizontal(shift_step, rows, cols);
      case "shift_reset":
        this.shift = 0;
        return;
      case "follow":
        return r.follow(!r.following);
      case "fold": {
        const hit = this.hover === null ? null : r.at(this.hover, h, this.isCode),
          row = hit?.row ?? r.target ?? r.shownRows()[r.top]?.row;
        if (row !== undefined) r.toggleFold(row);
        return;
      }
      case "fold_all":
        return r.toggleAll();
      case "copy":
      case "quit":
      case "edit":
        return;
    }
  }
  /** Starts grabbing or jumping the scrollbar when pressing on column `cols - 1`. */
  startScrollbarDrag(x: number, y: number, rows: number, cols: number): boolean {
    const h = View.body(rows),
      sb = this.reader.scrollbar(h);
    if (!sb || x !== cols - 1 || y < 1 || y > h) return false;
    const r = y - 1;
    if (r >= sb.from && r < sb.from + sb.thumb) {
      this.scrollbar_drag = { grab: r - sb.from };
    } else {
      const track = Math.max(1, h - sb.thumb),
        target_from = Math.max(0, Math.min(h - sb.thumb, r - Math.floor(sb.thumb / 2))),
        target_top = h <= sb.thumb ? 0 : Math.round((target_from * sb.max_top) / track);
      this.reader.scroll(target_top - this.reader.top, h);
      const next = this.reader.scrollbar(h);
      this.scrollbar_drag = { grab: next ? Math.max(0, Math.min(next.thumb - 1, r - next.from)) : 0 };
    }
    return true;
  }
  /** Continues dragging the scrollbar thumb to pane row `y`. */
  dragScrollbar(y: number, rows: number): boolean {
    if (!this.scrollbar_drag) return false;
    const h = View.body(rows),
      sb = this.reader.scrollbar(h);
    if (!sb) return true;
    const r = y - 1,
      track = Math.max(1, h - sb.thumb),
      target_from = Math.max(0, Math.min(h - sb.thumb, r - this.scrollbar_drag.grab)),
      target_top = h <= sb.thumb ? 0 : Math.round((target_from * sb.max_top) / track);
    this.reader.scroll(target_top - this.reader.top, h);
    return true;
  }
  /** Ends an active scrollbar drag; returns true if one was active. */
  endScrollbarDrag(): boolean {
    if (!this.scrollbar_drag) return false;
    this.scrollbar_drag = null;
    return true;
  }
  /** Source row of the fold pill under `(x, y)`, or null. */
  foldPillAt(x: number, y: number, rows: number): number | null {
    const h = View.body(rows);
    if (y < 1 || y > h) return null;
    const pill = this.fold_pills.get(y - 1);
    return pill && x >= pill.from && x < pill.to ? pill.row : null;
  }
  /** Source row of the pinned sticky context line at pane row `y`, or null. */
  pinnedRowAt(y: number, rows: number): number | null {
    const h = View.body(rows);
    if (y < 1 || y > h) return null;
    const hit = this.reader.at(y - 1, h, this.isCode);
    return hit && hit.index === null ? hit.row : null;
  }
  /** Scrolls the viewport so `row` sits at the top. */
  jumpToRow(row: number, rows: number): void {
    const h = View.body(rows);
    this.reader.following = false;
    this.reader.top = this.reader.shownIndex(row);
    this.reader.scroll(0, h);
  }
  /** Whether `(x, y)` sits over the clickable live/paused badge in the header. */
  followBadgeHit(x: number, y: number): boolean {
    return y === 0 && this.follow_badge !== null && x >= this.follow_badge.from && x < this.follow_badge.to;
  }
  /** The clickable footer shortcut item under `(x, y)`, or null. */
  footerItemAt(x: number, y: number, rows: number): { key: Key; from: number; to: number } | null {
    if (y !== rows - 1) return null;
    const item = this.footer_items.find(it => x >= it.from && x < it.to);
    if (!item) return null;
    const key = item.second && x >= (item.from + item.to) / 2 ? item.second : item.key;
    return { key, from: item.from, to: item.to };
  }
  /** A mouse report at `x`, `y` for standalone `corgi __view`. Returns `"quit"` or `"edit"` when clicked. */
  mouse(button: number, x: number, y: number, release: boolean, rows: number, cols = this.last_cols): Key | null {
    const h = View.body(rows),
      r = this.reader,
      plain = button & ~28,
      shift_mod = (button & 4) !== 0;
    this.last_cols = cols;
    this.hover_x = x;
    this.hover_y = y;
    this.hover = y >= 1 && y <= h ? y - 1 : null;
    if (release) {
      if (this.endScrollbarDrag()) return null;
      if (this.follow_press) {
        this.follow_press = false;
        if (this.followBadgeHit(x, y)) r.follow(!r.following);
        return null;
      }
      if (this.pin_press) {
        const pin = this.pin_press;
        this.pin_press = null;
        if (y === pin.y) this.jumpToRow(pin.row, rows);
        return null;
      }
      if (this.footer_press) {
        const item = this.footer_press;
        this.footer_press = null;
        if (y === rows - 1 && x >= item.from && x < item.to) {
          const k = item.second && x >= (item.from + item.to) / 2 ? item.second : item.key;
          if (k === "quit" || k === "edit") return k;
          this.key(k, rows, cols);
        }
      }
      return null;
    }
    if (plain === 32) {
      this.dragScrollbar(y, rows);
      return null;
    }
    if (plain === 35) return null;
    this.error = null;
    if (plain === 66 || plain === 67 || (shift_mod && (plain === 64 || plain === 65))) {
      this.scrollHorizontal(
        plain === 66 || (shift_mod && plain === 64) ? -wheel_shift_step : wheel_shift_step,
        rows,
        cols,
      );
      return null;
    }
    if (plain === 64 || plain === 65) {
      r.scroll(plain === 64 ? -3 : 3, h);
      return null;
    }
    if (plain !== 0) return null;
    if (this.followBadgeHit(x, y)) {
      this.follow_press = true;
      return null;
    }
    const footer = this.footer_items.find(it => y === rows - 1 && x >= it.from && x < it.to);
    if (footer) {
      this.footer_press = footer;
      return null;
    }
    if (this.startScrollbarDrag(x, y, rows, cols)) return null;
    const pin = this.pinnedRowAt(y, rows);
    if (pin !== null) {
      this.pin_press = { row: pin, y };
      return null;
    }
    const pill = this.foldPillAt(x, y, rows);
    if (pill !== null) {
      r.toggleFold(pill);
      return null;
    }
    // Pinned lines have no fold marker.
    const hit = x <= 1 && this.hover !== null ? r.at(this.hover, h, this.isCode) : null;
    if (hit && hit.index !== null && r.foldEnds().has(hit.row)) r.toggleFold(hit.row);
    return null;
  }
  /** The line the editor opens at: the one the text named while it shows,
   * else the first under the pinned lines. */
  lineShown(rows: number): number | null {
    const r = this.reader,
      h = View.body(rows),
      pins = r.pinned(h, this.isCode).length;
    if (r.target !== null) {
      const at = r.shownIndex(r.target);
      if (at >= r.top + pins && at < r.top + h) return r.source.number(r.target);
    }
    const first = r.at(pins, h, this.isCode);
    return first ? r.source.number(first.row) : this.line;
  }
  /** The pane column the file's text starts at, past its fold marks and line numbers. */
  get textColumn(): number {
    return this.reader.textColumn(this.isCode);
  }
  draw(cols: number, rows: number): string {
    const c = new Canvas(0, 0, cols, rows),
      w = new Writer();
    this.paint(c, cols, rows);
    w.write("\x1b[?2026h");
    c.flush(w);
    w.write("\x1b[?2026l");
    return w.s;
  }
  private scrollbarState(rows: number, cols: number): "idle" | "hover" | "drag" {
    if (this.scrollbar_drag !== null) return "drag";
    const h = View.body(rows);
    if (
      this.hover_x === cols - 1 &&
      this.hover_y !== null &&
      this.hover_y >= 1 &&
      this.hover_y <= h &&
      this.reader.scrollbar(h) !== null
    )
      return "hover";
    return "idle";
  }
  /** Fills `c`, `cols` by `rows`, with the header, the file and the keys. */
  paint(
    c: Canvas,
    cols: number,
    rows: number,
    selection: fileSelection.Summary | null = null,
    autoscroll: fileSelection.Autoscroll = "none",
  ): void {
    const colors = palette.colors,
      r = this.reader,
      s = r.source,
      h = View.body(rows);
    this.last_cols = cols;
    r.sync(h);
    c.fill(0, colors.surface);
    const meta = this.meta(),
      meta_w = displayWidth(meta.map(m => m.text).join(""));
    let x = c.text(1, 0, basename(s.path), colors.strong, colors.surface, true, cols - 2);
    const room = cols - 4 - meta_w - x;
    x = c.text(x + 2, 0, shortPath(directoryLabel(dirname(s.path)), room), colors.muted, colors.surface, false, room);
    let mx = cols - 1 - meta_w;
    let badge_from = -1,
      badge_to = -1;
    let probe = mx;
    for (const part of meta) {
      const w = displayWidth(part.text);
      if (part.clickable) {
        if (badge_from < 0) badge_from = probe;
        badge_to = probe + w;
      }
      probe += w;
    }
    this.follow_badge = badge_from >= 0 && badge_to > badge_from ? { from: badge_from, to: badge_to } : null;
    const badge_hover =
      this.follow_badge !== null &&
      this.hover_y === 0 &&
      this.hover_x !== null &&
      this.hover_x >= this.follow_badge.from &&
      this.hover_x < this.follow_badge.to;
    const badge_bg = badge_hover ? palette.mix(colors.surface, colors.selected, 65) : colors.surface;
    for (const part of meta) {
      const bg = part.clickable ? badge_bg : colors.surface,
        fg = part.clickable && badge_hover && part.color === colors.muted ? colors.text : part.color;
      mx = c.text(mx, 0, part.text, fg, bg, part.bold || (!!part.clickable && badge_hover));
    }
    r.draw(c, 0, 1, cols, h, {
      bg: null,
      hover: this.hover,
      hover_x: this.hover_x,
      context: this.isCode,
      folds: this.isCode,
      scrollbar: true,
      scrollbar_state: this.scrollbarState(rows, cols),
      fold_pills: this.fold_pills,
      shift: this.shift,
    });
    this.paintFooter(c, cols, rows, selection, autoscroll);
  }
  private footerShortcuts(): FooterShortcut[] {
    return this.reader.source.mode === "code"
      ? [
          { chord: "q", label: i18n.t`close`, key: "quit" },
          { chord: "e", label: i18n.t`edit`, key: "edit" },
          { chord: "z", label: i18n.t`fold`, key: "fold" },
          { chord: "Z", label: i18n.t`fold all`, key: "fold_all" },
          { chord: "space", label: i18n.t`page`, key: "page_down" },
          { chord: "g/G", label: i18n.t`top/end`, key: "top", second: "end" },
        ]
      : [
          { chord: "q", label: i18n.t`close`, key: "quit" },
          { chord: "e", label: i18n.t`edit`, key: "edit" },
          { chord: "F", label: i18n.t`follow`, key: "follow" },
          { chord: "space", label: i18n.t`page`, key: "page_down" },
          { chord: "g/G", label: i18n.t`top/end`, key: "top", second: "end" },
        ];
  }
  private paintFooter(
    c: Canvas,
    cols: number,
    rows: number,
    selection: fileSelection.Summary | null,
    autoscroll: fileSelection.Autoscroll,
  ): void {
    const colors = palette.colors,
      fy = rows - 1;
    c.fill(fy, null);
    this.footer_items = [];
    const right = this.footerRight(rows, selection, autoscroll),
      right_w = right ? displayWidth(right.text) : 0,
      shortcuts = this.footerShortcuts(),
      show_right = right !== null && right_w > 0 && (selection !== null || cols >= right_w + 20),
      reserve = show_right ? right_w + 2 : 0,
      max_left = Math.max(1, cols - 1 - reserve);
    let x = 1;
    for (let i = 0; i < shortcuts.length && x < max_left; i++) {
      if (i > 0) x += 2;
      const item = shortcuts[i],
        item_w = displayWidth(item.chord) + 1 + displayWidth(item.label),
        room = max_left - x;
      if (room <= 0 || (i > 0 && item_w > room)) break;
      const from = x,
        to = x + Math.min(item_w, room),
        hovered = this.hover_y === fy && this.hover_x !== null && this.hover_x >= from && this.hover_x < to,
        bg = hovered ? palette.mix(colors.bg, colors.selected, 60) : null;
      const after_key = c.text(x, fy, item.chord, hovered ? colors.strong : colors.muted, bg, hovered, room);
      x =
        after_key < max_left
          ? c.text(
              after_key,
              fy,
              ` ${item.label}`,
              hovered ? colors.text : colors.faint,
              bg,
              false,
              max_left - after_key,
            )
          : after_key;
      if (x > from) this.footer_items.push({ from, to: x, key: item.key, second: item.second });
    }
    if (show_right && right) {
      const rx = cols - 1 - right_w;
      if (rx >= 1) c.text(rx, fy, right.text, right.color, null, false, cols - 1 - rx);
    }
  }
  private footerRight(
    rows: number,
    selection: fileSelection.Summary | null,
    autoscroll: fileSelection.Autoscroll,
  ): { text: string; color: palette.Rgb } | null {
    const colors = palette.colors,
      r = this.reader,
      s = r.source;
    if (selection) {
      const arrow = autoscroll === "up" ? "▲ " : autoscroll === "down" ? "▼ " : "";
      if (selection.lines > 1) {
        const count = selection.lines,
          lines_label = i18n.t`${count} lines`,
          text =
            selection.from_line !== null && selection.to_line !== null
              ? `${arrow}L${selection.from_line}–${selection.to_line} · ${lines_label}`
              : `${arrow}${lines_label}`;
        return { text, color: colors.accent };
      }
      const count = selection.chars ?? 0,
        chars_label = count === 1 ? i18n.t`1 char` : i18n.t`${count} chars`,
        text =
          selection.from_line !== null ? `${arrow}L${selection.from_line} · ${chars_label}` : `${arrow}${chars_label}`;
      return { text, color: colors.accent };
    }
    const h = View.body(rows),
      pins = r.pinned(h, this.isCode).length,
      first = r.at(pins, h, this.isCode),
      num = first ? s.number(first.row) : null,
      shift_part = this.shift > 0 ? ` · +${this.shift}` : "";
    if (s.mode === "code" && s.count > 0 && num !== null)
      return { text: `L${num}/${s.count}${shift_part}`, color: colors.faint };
    if (num !== null) return { text: `L${num}${shift_part}`, color: colors.faint };
    if (this.shift > 0) return { text: `+${this.shift}`, color: colors.faint };
    return null;
  }
  private meta(): MetaPart[] {
    const colors = palette.colors,
      r = this.reader,
      s = r.source,
      bytes = size(s.size),
      failure = this.error ?? s.error;
    if (failure !== null) return [{ text: i18n.t`Can't read it: ${failure}`, color: colors.hot, bold: false }];
    if (s.mode === "code") {
      const count = s.lines.length;
      return [{ text: i18n.t`${count} lines · ${bytes}`, color: colors.faint, bold: false }];
    }
    if (s.scan !== null && s.seeking !== null)
      return [{ text: progressLabel(s.seeking, s.scan), color: colors.accent, bold: false }];
    const fresh = r.fresh;
    const out: MetaPart[] = [{ text: `${bytes}  `, color: colors.faint, bold: false }];
    if (r.following) out.push({ text: i18n.t`● following`, color: colors.accent, bold: true, clickable: true });
    else {
      out.push({ text: i18n.t`‖ paused`, color: colors.muted, bold: false, clickable: true });
      if (fresh > 0) out.push({ text: i18n.t` · ${fresh} new`, color: colors.accent, bold: false, clickable: true });
    }
    return out;
  }
}

const enter = "\x1b[?1049h\x1b[?25l\x1b[?1003h\x1b[?1006h",
  leave = "\x1b[?1006l\x1b[?1003l\x1b[?25h\x1b[?1049l";
/** Draws at most this often while a log streams. */
const frame_ms = 33;

/** What a viewer that draws the file sends the pane's process: stop
 * drawing, open the editor at `line`, switch to another file, or end. */
export const quiet_request = "\x1b_corgi-view;quiet;\x1b\\";
export const editRequest = (line: number | null) => `\x1b_corgi-view;edit;${line ?? ""}\x1b\\`;
export const openRequest = (file: FileView) =>
  `\x1b_corgi-view;open;${Buffer.from(
    JSON.stringify({ path: file.path, line: file.line, end_line: file.end_line, column: file.column }),
  ).toString("base64")}\x1b\\`;
export const quit_request = "\x1b_corgi-view;quit;\x1b\\";
const lead = "\x1b_corgi-view;";
const request = /\x1b_corgi-view;(quiet|edit|open|quit);([A-Za-z0-9+/=]*)\x1b\\/;
export type Request = "quiet" | "quit" | { edit: number | null } | { open: FileView };
function parseOpenPayload(encoded: string): FileView | null {
  try {
    const value = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as Record<string, unknown>;
    if (!value || typeof value !== "object" || typeof value.path !== "string" || !value.path) return null;
    const whole = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null);
    const line = whole(value.line);
    return {
      path: resolve(value.path),
      line,
      end_line: validEndLine(line, whole(value.end_line)),
      column: whole(value.column),
    };
  } catch {
    return null;
  }
}
/** The requests in what the pane's process read, the keys around them, and
 * what's left of a request still arriving. */
export function requests(text: string): { found: Request[]; other: string; rest: string } {
  const found: Request[] = [];
  let other = "";
  for (let m = request.exec(text); m; m = request.exec(text)) {
    const kind = m[1],
      arg = m[2];
    if (kind === "edit") {
      if (/^\d*$/.test(arg)) found.push({ edit: arg ? Number(arg) : null });
    } else if (kind === "open") {
      const opened = parseOpenPayload(arg);
      if (opened) found.push({ open: opened });
    } else if (arg === "") {
      found.push(kind as "quiet" | "quit");
    }
    other += text.slice(0, m.index);
    text = text.slice(m.index + m[0].length);
  }
  // A read can end anywhere in one, after its first byte too.
  let at = text.lastIndexOf(lead);
  const escape = text.lastIndexOf("\x1b");
  if (at < 0 && escape >= 0 && lead.startsWith(text.slice(escape))) at = escape;
  if (at < 0 || text.length - at > 16384) return { found, other: other + text, rest: "" };
  return { found, other: other + text.slice(0, at), rest: text.slice(at) };
}
const sameView = (a: FileView, b: FileView): boolean =>
  a.path === b.path && a.line === b.line && a.end_line === b.end_line && a.column === b.column;

type ClickTarget =
  | { kind: "follow" }
  | { kind: "pin"; row: number; y: number }
  | { kind: "pill"; row: number; x: number; y: number }
  | { kind: "footer"; key: Key; from: number; to: number };

/** A pane's file as this viewer reads and shows it. */
export class Hosted {
  view: View | null = null;
  error: string | null = null;
  private closed = false;
  private gesture = new fileSelection.Gesture();
  private cols = 80;
  private rows = 24;
  private pending_request = "";
  private pending_copy: string | null = null;
  private click_target: ClickTarget | null = null;
  constructor(
    readonly file: FileView,
    readonly files: fileAccess.Files,
    wake: () => void,
    failed?: (reason: string) => void,
  ) {
    Source.open(file.path, { line: file.line, changed: wake, files }).then(
      source => {
        if (this.closed) return void source.close();
        // The pane was asked for a line deep in a large file, so it scans on without asking.
        if (source.far) void source.find();
        this.view = new View(new Reader(source, file.line, file.column, file.end_line), file.line);
        wake();
      },
      error => {
        if (this.closed) return;
        this.error = errors.name(error) ?? "ReadFailed";
        failed?.(this.error);
        wake();
      },
    );
  }
  shows(file: FileView, files: fileAccess.Files): boolean {
    return files === this.files && sameView(file, this.file);
  }
  /** True while actively dragging a text selection or the scrollbar thumb. */
  get dragging(): boolean {
    return this.gesture.dragging || (this.view?.draggingScrollbar ?? false);
  }
  /** Current edge autoscroll direction during a drag selection. */
  get autoscroll(): fileSelection.Autoscroll {
    return this.gesture.autoscroll;
  }
  /** Consumes any pane-process request queued by a footer click (`q close` / `e edit`). */
  takeRequest(): string {
    const req = this.pending_request;
    this.pending_request = "";
    return req;
  }
  /** Consumes any text queued for copying by a keyboard shortcut (`y` / `Ctrl+C`). */
  takeCopy(): string | null {
    const text = this.pending_copy;
    this.pending_copy = null;
    return text;
  }
  /** Stops an active drag or autoscroll (e.g. when focus leaves or a release was dropped). */
  cancelDrag(): void {
    this.gesture.cancelDrag();
    this.view?.endScrollbarDrag();
    this.click_target = null;
  }
  private viewport(rows: number, cols: number): fileSelection.Viewport {
    const view = this.view!;
    return { reader: view.reader, rows, cols, code: view.isCode, shift: view.shift, text_col: view.textColumn };
  }
  /** Applies the key a viewer encoded for the pane; a paste is no key.
   * Returns what to send the pane's process, if anything. */
  key(bytes: string | Uint8Array | number[], rows: number): string {
    const view = this.view,
      raw = typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("latin1"),
      key = keys[raw];
    if (raw === "\x1b" && view && this.gesture.hasSelection(view.reader.source)) {
      this.gesture.clear();
      return "";
    }
    if (raw === "\x03" && view && this.gesture.hasSelection(view.reader.source)) {
      this.pending_copy = this.gesture.selectedText(view.reader.source);
      return "";
    }
    if (key === "copy" && view) {
      this.pending_copy = this.gesture.selectedText(view.reader.source);
      return "";
    }
    if (key === "quit") return quit_request;
    if (key === "edit") return editRequest(view ? view.lineShown(rows) : this.file.line);
    if (key && view) {
      this.cancelDrag();
      view.key(key, rows, this.cols);
    }
    return "";
  }
  /** A mouse report in the pane's cells, with or without Shift. A drag
   * selects the text it crosses (scrolling at top/bottom edges); returns that text when it ends, to copy. */
  mouse(
    button: number,
    x: number,
    y: number,
    release: boolean,
    rows: number,
    cols = this.cols,
    now = milliTimestamp(),
  ): string | null {
    const view = this.view,
      plain = button & ~28,
      shift_mod = (button & 4) !== 0;
    if (!view) return null;
    this.cols = cols;
    this.rows = rows;
    const h = View.body(rows);
    view.hover_x = x;
    view.hover_y = y;
    view.hover = y >= 1 && y <= h ? y - 1 : null;
    const vp = this.viewport(rows, cols);
    if (release) {
      if (view.endScrollbarDrag()) {
        this.click_target = null;
        return null;
      }
      const target = this.click_target;
      this.click_target = null;
      if (target?.kind === "follow") {
        if (view.followBadgeHit(x, y)) view.reader.follow(!view.reader.following);
        return null;
      }
      if (target?.kind === "footer") {
        if (y === rows - 1 && x >= target.from && x < target.to) {
          if (target.key === "quit") this.pending_request = quit_request;
          else if (target.key === "edit") this.pending_request = editRequest(view.lineShown(rows));
          else view.key(target.key, rows, cols);
        }
        return null;
      }
      if (target?.kind === "pin") {
        if (y === target.y) view.jumpToRow(target.row, rows);
        return null;
      }
      if (target?.kind === "pill" && x === target.x && y === target.y) {
        this.gesture.clear();
        view.reader.toggleFold(target.row);
        return null;
      }
      return this.gesture.release(vp);
    }
    if (plain === 32) {
      if (view.dragScrollbar(y, rows)) return null;
      if (this.click_target && this.click_target.kind !== "pill") {
        if (
          (this.click_target.kind === "pin" && y !== this.click_target.y) ||
          (this.click_target.kind === "follow" && !view.followBadgeHit(x, y)) ||
          (this.click_target.kind === "footer" &&
            (y !== rows - 1 || x < this.click_target.from || x >= this.click_target.to))
        )
          this.click_target = null;
        return null;
      }
      if (this.click_target?.kind === "pill" && (x !== this.click_target.x || y !== this.click_target.y))
        this.click_target = null;
      this.gesture.drag(vp, x, y, now);
      return null;
    }
    if (plain === 35) {
      if (this.dragging) this.cancelDrag();
      return null;
    }
    view.error = null;
    if (plain === 66 || plain === 67 || (shift_mod && (plain === 64 || plain === 65))) {
      view.scrollHorizontal(
        plain === 66 || (shift_mod && plain === 64) ? -wheel_shift_step : wheel_shift_step,
        rows,
        cols,
      );
      if (this.gesture.dragging) this.gesture.afterScroll(this.viewport(rows, cols));
      return null;
    }
    if (plain === 64 || plain === 65) {
      view.reader.scroll(plain === 64 ? -3 : 3, h);
      if (this.gesture.dragging) {
        if (view.reader.following) view.reader.following = false;
        this.gesture.afterScroll(vp);
      }
      return null;
    }
    if (plain !== 0) {
      this.cancelDrag();
      return null;
    }
    this.click_target = null;
    if (view.followBadgeHit(x, y)) {
      this.click_target = { kind: "follow" };
      return null;
    }
    if (y === 0) {
      this.gesture.clear();
      return null;
    }
    const footer = view.footerItemAt(x, y, rows);
    if (footer) {
      this.click_target = { kind: "footer", ...footer };
      return null;
    }
    if (y >= rows - 1) {
      this.gesture.clear();
      return null;
    }
    if (view.startScrollbarDrag(x, y, rows, cols)) {
      this.gesture.clear();
      return null;
    }
    const pin = view.pinnedRowAt(y, rows);
    if (pin !== null) {
      this.gesture.clear();
      this.click_target = { kind: "pin", row: pin, y };
      return null;
    }
    // Pinned lines have no fold marker.
    const hit = view.hover !== null ? view.reader.at(view.hover, h, view.isCode) : null;
    if (view.isCode && x <= 1 && hit && hit.index !== null && view.reader.foldEnds().has(hit.row)) {
      view.reader.toggleFold(hit.row);
      return null;
    }
    const marks = view.isCode ? 2 : 0;
    if (x < view.textColumn) {
      const has_numbers = view.reader.source.number(view.reader.source.count - 1) !== null;
      if (has_numbers && x >= marks) this.gesture.press(vp, x, y, now, "line");
      else this.gesture.clear();
      return null;
    }
    const pill = view.foldPillAt(x, y, rows);
    if (pill !== null) this.click_target = { kind: "pill", row: pill, x, y };
    this.gesture.press(vp, x, y, now);
    return null;
  }
  /** Advances Ghostty-policy edge autoscroll by 1 row when due. Returns true when viewport/selection changed. */
  tick(rows = this.rows, cols = this.cols, now = milliTimestamp()): boolean {
    if (!this.view) return false;
    this.rows = rows;
    this.cols = cols;
    return this.gesture.tick(this.viewport(rows, cols), now);
  }
  /** Next autoscroll tick timestamp (`milliTimestamp`), or `Infinity` when idle. */
  autoscrollDue(rows = this.rows, cols = this.cols): number {
    if (!this.view) return Infinity;
    return this.gesture.autoscrollDue(this.viewport(rows, cols));
  }
  /** The host pointer shape for pane-local `(x, y)`. */
  pointerShape(x: number, y: number, cols = this.cols, rows = this.rows): PointerShape {
    const view = this.view;
    if (!view) return "default";
    if (view.draggingScrollbar) return "grabbing";
    if (this.gesture.dragging) return "text";
    if (x < 0 || y < 0 || x >= cols || y >= rows) return "default";
    if (y === 0) return view.followBadgeHit(x, y) ? "pointer" : "default";
    if (y === rows - 1) return view.footerItemAt(x, y, rows) ? "pointer" : "default";
    const h = View.body(rows),
      sb = view.reader.scrollbar(h);
    if (sb && x === cols - 1) {
      const r = y - 1;
      return r >= sb.from && r < sb.from + sb.thumb ? "grab" : "pointer";
    }
    if (view.pinnedRowAt(y, rows) !== null) return "pointer";
    if (view.foldPillAt(x, y, rows) !== null) return "pointer";
    const hit = view.reader.at(y - 1, h, view.isCode);
    if (view.isCode && x <= 1)
      return hit && hit.index !== null && view.reader.foldEnds().has(hit.row) ? "pointer" : "default";
    if (x < view.textColumn) return hit && view.reader.source.number(hit.row) !== null ? "pointer" : "default";
    return "text";
  }
  /** Draws the pane at `x`, `y`, dimmed behind a dialog; `hover` is the pane row under the pointer. */
  draw(
    w: Writer,
    x: number,
    y: number,
    cols: number,
    rows: number,
    hover: number | null,
    dim = false,
    hover_x: number | null = null,
  ): void {
    const c = new Canvas(x, y, cols, rows),
      colors = palette.colors,
      view = this.view;
    this.cols = cols;
    this.rows = rows;
    if (view) {
      const suppress_hover = this.dragging;
      view.hover_y = suppress_hover ? null : hover;
      view.hover_x = suppress_hover ? null : hover_x;
      view.hover = !suppress_hover && hover !== null && hover >= 1 && hover <= View.body(rows) ? hover - 1 : null;
      view.reader.sync(View.body(rows));
      this.gesture.sync(view.reader.source);
      const vp = this.viewport(rows, cols),
        scroll_dir = this.gesture.autoscrollDue(vp) < Infinity ? this.gesture.autoscroll : "none";
      view.paint(c, cols, rows, this.gesture.summary(view.reader.source), scroll_dir);
      this.gesture.paint(c, vp);
    } else {
      const failure = this.error;
      for (let r = 0; r < rows; r++) c.fill(r, r === 0 ? colors.surface : null);
      c.text(1, 0, basename(this.file.path), colors.strong, colors.surface, true, cols - 2);
      if (failure !== null) c.text(1, 1, i18n.t`Can't read it: ${failure}`, colors.hot, null, false, cols - 2);
      else c.text(1, 1, i18n.t`Reading…`, colors.muted, null, false, cols - 2);
    }
    if (dim) c.fade();
    c.flush(w);
  }
  close(): void {
    this.closed = true;
    this.gesture.clear();
    void this.view?.reader.source.close();
  }
}
/** How long an optimistic file switch holds while the pane's process updates `pane.view`. */
const pending_open_ms = 2000;
/** The files a viewer shows in place of its panes. */
export class Panes {
  private shown = new Map<number, Hosted>();
  private pending = new Map<
    number,
    { file: FileView; files: fileAccess.Files; until: number; failed?: (reason: string) => void }
  >();
  constructor(private wake: () => void) {}
  /** Switches `pane` to `file` immediately while the pane's process opens it. */
  open(
    pane: number,
    file: FileView,
    files: fileAccess.Files,
    now = Date.now(),
    failed?: (reason: string) => void,
    latency = 0,
  ): void {
    this.shown.get(pane)?.close();
    const entry = { file, files, until: now + pending_open_ms + Math.max(0, latency), failed };
    this.pending.set(pane, entry);
    this.shown.set(
      pane,
      new Hosted(file, files, this.wake, reason => {
        if (this.pending.get(pane) !== entry) return;
        this.pending.delete(pane);
        failed?.(reason);
      }),
    );
  }
  /** Reads the files `panes` name, and lets go of the rest. `opened` hears
   * of each pane this viewer starts to draw. */
  sync(
    panes: { id: number; view: FileView | null }[],
    files: fileAccess.Files,
    opened: (pane: number) => void = () => {},
    now = Date.now(),
  ): void {
    const live = new Set<number>();
    for (const pane of panes) {
      if (!pane.view) continue;
      live.add(pane.id);
      const waiting = this.pending.get(pane.id);
      if (waiting) {
        if (waiting.files === files && sameView(pane.view, waiting.file)) this.pending.delete(pane.id);
        else if (waiting.files === files && now < waiting.until) continue;
        else {
          this.pending.delete(pane.id);
          if (waiting.files === files) waiting.failed?.(this.shown.get(pane.id)?.error ?? "ReadFailed");
        }
      }
      const had = this.shown.get(pane.id);
      if (had?.shows(pane.view, files)) continue;
      had?.close();
      this.shown.set(pane.id, new Hosted(pane.view, files, this.wake));
      opened(pane.id);
    }
    for (const [id, hosted] of this.shown) {
      if (live.has(id)) continue;
      hosted.close();
      this.shown.delete(id);
      this.pending.delete(id);
    }
  }
  get(pane: number): Hosted | null {
    return this.shown.get(pane) ?? null;
  }
  entries(): IterableIterator<[number, Hosted]> {
    return this.shown.entries();
  }
  autoscrolling(): boolean {
    for (const hosted of this.shown.values()) if (hosted.autoscroll !== "none") return true;
    return false;
  }
  clear(): void {
    for (const hosted of this.shown.values()) hosted.close();
    this.shown.clear();
    this.pending.clear();
  }
}

/** Keeps the file `file` gives named to the daemon at `socket` for `pane`,
 * again whenever a reloaded daemon has forgotten it. */
function naming(pane: number, socket: string, file: () => FileView | null): { tell(): Promise<void>; close(): void } {
  let conn = new rpc.Connection(socket),
    retry: ReturnType<typeof setTimeout> | null = null,
    closed = false;
  const tell = async () => {
    const named = file();
    await conn.call("pane.view", {
      pane,
      path: named?.path ?? null,
      line: named?.line ?? null,
      end_line: named?.end_line ?? null,
      column: named?.column ?? null,
      switchable: named !== null,
    });
  };
  const watch = () =>
    conn.onClose(() => {
      const again = async (wait: number) => {
        retry = null;
        if (closed) return;
        conn.close();
        conn = new rpc.Connection(socket);
        try {
          await tell();
          watch();
        } catch {
          retry = setTimeout(() => void again(Math.min(wait * 2, 2000)), wait);
        }
      };
      if (!closed) retry = setTimeout(() => void again(250), 100);
    });
  watch();
  return {
    // A daemon that doesn't take the name leaves the process drawing.
    tell: () => tell().catch(() => {}),
    close() {
      closed = true;
      if (retry) clearTimeout(retry);
      conn.close();
    },
  };
}

/** Runs the file view in this pane until `q`. */
export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write("usage: corgi __view PATH [--line N] [--end-line N] [--column N]\n");
    process.exitCode = 2;
    return;
  }
  const out = process.stdout;
  let timer: ReturnType<typeof setTimeout> | null = null,
    last = 0,
    view: View | null = null,
    paused = false,
    // A viewer draws the file itself.
    quiet = false,
    closed = false,
    generation = 0,
    path = args.path,
    line = args.line,
    end_line = args.end_line,
    column = args.column;
  const draw = () => {
    timer = null;
    if (!view || paused || quiet) return;
    last = Date.now();
    out.write(view.draw(out.columns || 80, out.rows || 24));
  };
  const schedule = () => {
    if (timer === null) timer = setTimeout(draw, Math.max(0, last + frame_ms - Date.now()));
  };
  let source: Source;
  try {
    source = await Source.open(path, { line, changed: schedule });
  } catch (error) {
    process.stderr.write(`corgi: can't read ${path}: ${errors.name(error) ?? "unknown error"}\n`);
    process.exitCode = 1;
    return;
  }
  // A line deep in a large file: the pane was asked for it, so it scans on without asking.
  if (source.far) void source.find();
  view = new View(new Reader(source, line, column, end_line), line);
  out.write(enter);
  process.stdin.setRawMode?.(true);
  process.stdin.resume();
  // In a Corgi pane, its viewers hear which file this is; the editor has the pane while it runs.
  const pane = Number(process.env.CORGI_PANE) || 0,
    named =
      pane > 0
        ? naming(pane, process.env.CORGI_SOCKET || os.socketPath(), () =>
            paused ? null : { path, line, end_line, column },
          )
        : null;
  void named?.tell();
  const parser = new terminalInput.Parser();
  let escape: ReturnType<typeof setTimeout> | null = null;
  let finished!: () => void;
  const done = new Promise<void>(resolve => (finished = resolve));
  /** Switches this pane to `next`, closing the previous file once it's open. */
  const switchTo = (next: FileView) => {
    const gen = ++generation;
    void Source.open(next.path, { line: next.line, changed: schedule }).then(
      opened => {
        if (closed || gen !== generation) return void opened.close();
        const previous = source;
        source = opened;
        void previous.close();
        if (source.far) void source.find();
        path = next.path;
        line = next.line;
        end_line = next.end_line;
        column = next.column;
        view = new View(new Reader(source, line, column, end_line), line);
        void named?.tell();
        draw();
      },
      error => {
        if (closed || gen !== generation) return;
        if (view) view.error = errors.name(error) ?? "ReadFailed";
        void named?.tell();
        draw();
      },
    );
  };
  /** Runs the editor at `at`, the line a viewer shows, or at the one drawn here. */
  const edit = async (at: number | null = view!.lineShown(out.rows || 24)) => {
    const editor = process.env.VISUAL || process.env.EDITOR || "vi";
    paused = true;
    await named?.tell();
    out.write(leave);
    process.stdin.setRawMode?.(false);
    process.stdin.pause();
    try {
      const child = Bun.spawn(editorCommand(editor, path, at), { stdio: ["inherit", "inherit", "inherit"] });
      await child.exited;
    } catch {
      // A missing editor leaves the view as it was.
    }
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    out.write(enter);
    paused = false;
    // A viewer comes back where the editor opened.
    if (at !== line) {
      end_line = null;
      column = null;
    }
    line = at;
    await named?.tell();
    draw();
  };
  const take = (events: terminalInput.Input[]) => {
    if (escape) clearTimeout(escape);
    escape = null;
    if (paused) return;
    const rows = out.rows || 24,
      cols = out.columns || 80;
    for (const event of input(events)) {
      if ("mouse" in event) {
        const m = event.mouse,
          clicked = view!.mouse(m.button, m.x, m.y, m.release, rows, cols);
        if (clicked === "quit") return finished();
        if (clicked === "edit") return void edit();
        continue;
      }
      if (event.key === "quit") return finished();
      if (event.key === "edit") return void edit();
      view!.key(event.key, rows, cols);
    }
    schedule();
    // A read can end partway through a key; a lone Escape is one once nothing follows it.
    const due = parser.due();
    if (due !== Infinity) escape = setTimeout(() => take(parser.expire()), Math.max(0, due - performance.now()));
  };
  let pending = "",
    held: ReturnType<typeof setTimeout> | null = null;
  process.stdin.on("data", (data: Buffer) => {
    if (held) clearTimeout(held);
    held = null;
    if (paused) return;
    const asked = requests(pending + data.toString("latin1"));
    pending = asked.rest;
    // What began like a request and went no further was keys, such as Escape.
    if (pending)
      held = setTimeout(
        () => {
          const keys = pending;
          pending = "";
          take(parser.feed(Buffer.from(keys, "latin1")));
        },
        pending.startsWith(lead) ? 500 : 50,
      );
    for (const found of asked.found) {
      if (found === "quit") return finished();
      if (found === "quiet") quiet = true;
      else if ("open" in found) switchTo(found.open);
      else return void edit(found.edit);
    }
    if (asked.other) take(parser.feed(Buffer.from(asked.other, "latin1")));
  });
  out.on("resize", schedule);
  draw();
  await done;
  closed = true;
  if (timer) clearTimeout(timer);
  if (escape) clearTimeout(escape);
  if (held) clearTimeout(held);
  named?.close();
  out.write(leave);
  process.stdin.setRawMode?.(false);
  await source.close();
  process.exit(0);
}
