//! A short slide between two terminal cards, with one frame changing height.
import { Rect } from "./layout";
import * as palette from "./palette";
import { Writer, codepointWidth } from "./text";
import { writeMark, type MarkClip, type Marks } from "./provider_mark";
import { brandOf } from "./process_name";
import { cols as mark_cols } from "./tab_icons";

export const duration_ms = 260;
type Cell = { text: string; style: string; width: number };
type CardMark = { provider: Parameters<Marks>[0]; col: number; row: number; clip?: MarkClip };
export type Frame = { box: Rect; cells: (Cell | null)[][]; marks: CardMark[] };

/** Keeps raster marks out of the captured text so they can move with their card. */
export function slideMarks(place: Marks | null) {
  const marks: CardMark[] = [];
  const capture: Marks | null =
    place &&
    ((provider, col, row) => {
      if (!brandOf(provider)) return false;
      marks.push({ provider, col, row });
      return true;
    });
  return { marks, capture, place };
}

/** Capture the CUP/SGR output our cards draw; no terminal or native surface. */
export function capture(text: string, box: Rect): Frame {
  const cells: Frame["cells"] = Array.from({ length: box.h }, () => Array(box.w).fill(null));
  let x = 0,
    y = 0,
    style = "\x1b[0m";
  for (const part of text.matchAll(/\x1b\[[0-?]*[ -/]*[@-~]|[^\x1b]+/g)) {
    const value = part[0];
    if (value.startsWith("\x1b[")) {
      const fields = value.slice(2, -1);
      switch (value.at(-1)) {
        case "H": {
          const [row = 1, col = 1] = fields.split(";").map(Number);
          x = col - 1 - box.x;
          y = row - 1 - box.y;
          break;
        }
        case "m":
          style = fields === "" || fields === "0" || fields.startsWith("0;") ? value : style + value;
          break;
      }
      continue;
    }
    for (const ch of value) {
      const width = codepointWidth(ch.codePointAt(0)!);
      if (width === 0) {
        const previous = cells[y]?.[x - 1] ?? cells[y]?.[x - 2];
        if (previous) previous.text += ch;
        continue;
      }
      if (cells[y] && x >= 0 && x + width <= box.w) {
        cells[y][x] = { text: ch, style, width };
        if (width === 2) cells[y][x + 1] = null;
      }
      x += width;
    }
  }
  return { box, cells, marks: [] };
}

/** Paints fallback glyphs in the styled cells reserved for rejected images. */
function drawMarks(w: Writer, frame: Frame, place: Marks | null | undefined): void {
  for (const { provider, col, row, clip } of frame.marks) {
    if (place?.(provider, col, row, clip) || (clip && col < clip.left)) continue;
    const cell = frame.cells[row - frame.box.y]?.[col - frame.box.x];
    if (!cell) continue;
    w.write(cell.style);
    writeMark(w, provider, col, row, null, clip ? clip.right - col : mark_cols);
    w.write("\x1b[0m");
  }
}

export class Slide {
  private last: Frame | null = null;
  private from: Frame | null = null;
  private started = 0;
  private progress = 1;
  private direction = 1;
  private size = "";

  start(direction: number, now: number): void {
    this.from = this.last;
    this.started = now;
    this.progress = this.from ? 0 : 1;
    this.direction = direction;
  }
  get active(): boolean {
    return this.from !== null;
  }
  /** Only the input clock advances the slide; repeated draws are identical. */
  tick(now: number): boolean {
    if (!this.from) return false;
    this.progress = Math.min(1, Math.max(0, (now - this.started) / duration_ms));
    if (this.progress === 1) this.from = null;
    return true;
  }
  draw(
    w: Writer,
    text: string,
    box: Rect,
    cols: number,
    rows: number,
    framed = true,
    pictures?: ReturnType<typeof slideMarks>,
  ): Rect {
    const size = `${cols}:${rows}`;
    if (size !== this.size) this.from = null;
    this.size = size;
    const target = capture(text, box),
      from = this.from;
    if (pictures) target.marks = pictures.marks;
    if (!from || from.box.w !== box.w) {
      this.from = null;
      this.last = target;
      w.write(text);
      drawMarks(w, target, pictures?.place);
      return box;
    }
    const t = 1 - (1 - this.progress) ** 3,
      mix = (a: number, b: number) => Math.round(a + (b - a) * t),
      frame = new Rect(mix(from.box.x, box.x), mix(from.box.y, box.y), box.w, mix(from.box.h, box.h)),
      inset = framed ? 1 : 0,
      width = box.w - inset * 2,
      distance = Math.round(width * t),
      offsets = this.direction > 0 ? [-distance, width - distance] : [distance, distance - width],
      surface = new palette.Style({ fg: "text", bg: "surface" }).sgr(),
      border = new palette.Style({ fg: "line", bg: "surface" }).sgr(),
      painted: Frame = { box: frame, cells: [], marks: [] };
    for (const [i, source] of [from, target].entries()) {
      const dx = frame.x - source.box.x + offsets[i];
      for (const mark of source.marks) {
        const y = mark.row - source.box.y;
        if (y >= Math.min(source.box.h, frame.h) - inset) continue;
        const col = mark.col + dx,
          row = frame.y + y,
          left = Math.max(frame.x + inset, mark.clip ? mark.clip.left + dx : col),
          right = Math.min(frame.x + frame.w - inset, mark.clip ? mark.clip.right + dx : col + mark_cols);
        if (left >= right) continue;
        const clip = { left, right };
        painted.marks.push({ provider: mark.provider, col, row, clip });
      }
    }
    for (let y = 0; y < frame.h; y++) {
      const line: (Cell | null)[] = Array.from({ length: frame.w }, () => ({ text: " ", style: surface, width: 1 }));
      const edge = framed && (y === 0 || y === frame.h - 1);
      if (edge) {
        for (const cell of line) {
          cell!.text = "─";
          cell!.style = border;
        }
      }
      if (framed) {
        line[0] = { text: y === 0 ? "╭" : edge ? "╰" : "│", style: border, width: 1 };
        line[frame.w - 1] = { text: y === 0 ? "╮" : edge ? "╯" : "│", style: border, width: 1 };
      }
      if (y < frame.h - inset) {
        for (const [i, source] of [from, target].entries()) {
          if (y >= source.box.h - inset) continue;
          for (let x = inset; x < source.box.w - inset; x++) {
            const cell = source.cells[y]?.[x],
              dest = x + offsets[i];
            if (!cell || dest < inset || dest + cell.width > frame.w - inset) continue;
            line[dest] = cell;
            if (cell.width === 2) line[dest + 1] = null;
          }
        }
      }
      painted.cells.push(line);
      w.write(`\x1b[${frame.y + y + 1};${frame.x + 1}H`);
      let style = "";
      for (const cell of line) {
        if (!cell) continue;
        if (cell.style !== style) w.write((style = cell.style));
        w.write(cell.text);
      }
    }
    // A small highlight follows the seam along the bottom edge.
    const seam = this.direction > 0 ? width - distance : distance;
    if (framed && seam > 0 && seam < width) {
      const glow = palette.fgRgb(palette.mix(palette.colors.line, palette.colors.accent, 65));
      w.write(`\x1b[${frame.y + frame.h};${frame.x + seam + 1}H${border}${glow}━`);
    }
    drawMarks(w, painted, pictures?.place);
    w.write("\x1b[0m\x1b[?25l");
    this.last = painted;
    return frame;
  }
}
