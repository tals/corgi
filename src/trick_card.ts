import * as i18n from "./i18n";
import * as palette from "./palette";
import * as text from "./text";
import * as trickUi from "./trick_ui";
import type * as tricks from "./tricks";
import { Rect } from "./layout";

/** A title item's card: where it goes, how its lines fit and what is under
 * the pointer. trick_card_state.ts says when it shows. */
export const max_inner = 72;
/** Lines inside the frame, the title's among them. */
export const max_lines = 20;
export const min_cols = 32;
export const min_rows = 12;

/** Text, or a button with its brackets, `w` cells wide at `x` inside the frame. */
export interface Part {
  x: number;
  w: number;
  spans: tricks.Span[];
  button?: { action: string; slot: string };
}
export type Line = { kind: "rule" } | { kind: "row"; parts: Part[] };
export interface Layout {
  inner: number;
  lines: Line[];
}
export interface Button {
  action: string;
  slot: string;
  line: number;
  x: number;
  w: number;
}
export interface Card {
  trick: string;
  rect: Rect;
  card: tricks.Card;
  layout: Layout;
  /** Content lines shown, and the first of them. */
  shown: number;
  offset: number;
  held: boolean;
  focus: string | null;
}
export type Hit = { kind: "close" } | { kind: "button"; action: string; slot: string } | { kind: "card" };

function natural(node: tricks.Element): number {
  switch (node.kind) {
    case "text":
      return trickUi.width(node.spans);
    case "button":
      return trickUi.width(node.spans) + 4;
    case "rule":
      return 0;
    case "gap":
      return 1;
    case "column":
      return Math.max(0, ...node.children.map(natural));
    case "row": {
      const items = flat(node);
      return items.reduce((n, item, i) => n + natural(item) + space(items, i), 0);
    }
  }
}
/** A row's items, those of rows inside it among them. */
function flat(row: tricks.Element & { kind: "row" }): tricks.Element[] {
  return row.children.flatMap(child => (child.kind === "row" ? flat(child) : [child]));
}
/** The cell before item `i`; a gap brings its own. */
function space(items: tricks.Element[], i: number): number {
  return i > 0 && items[i].kind !== "gap" && items[i - 1].kind !== "gap" ? 1 : 0;
}
/** `spans` within `room` cells, ending in `…` when cut. */
function shorten(spans: tricks.Span[], room: number): tricks.Span[] {
  if (trickUi.width(spans) <= room) return spans;
  const out: tricks.Span[] = [];
  let left = room - 1;
  for (const span of spans) {
    const cells = trickUi.width([span]);
    if (cells <= left) {
      out.push(span);
      left -= cells;
      continue;
    }
    if (left < 0) break;
    const { icon, ...style } = span;
    out.push({ ...style, text: (icon ? "" : text.clipped(span.text, left)) + "…" });
    break;
  }
  return out;
}
/** `node` within `width` cells, one entry for each line. */
function lines(node: tricks.Element, width: number): Line[] {
  switch (node.kind) {
    case "rule":
      return [{ kind: "rule" }];
    case "gap":
      return [];
    case "column":
      return node.children.flatMap(child => lines(child, width));
    case "text":
      return [{ kind: "row", parts: [{ x: 0, w: width, spans: shorten(node.spans, width) }] }];
    case "button": {
      const w = Math.min(width, natural(node));
      const button = { action: node.action, slot: node.slot ?? node.action };
      return [{ kind: "row", parts: [{ x: 0, w, spans: shorten(node.spans, w - 4), button }] }];
    }
    case "row":
      return rowLines(flat(node), width);
  }
}
/** The narrowest `node` may get: every button in it stays whole. */
function minimum(node: tricks.Element): number {
  switch (node.kind) {
    case "text":
      return Math.min(1, natural(node));
    case "button":
    case "gap":
    case "rule":
      return natural(node);
    case "column":
    case "row":
      return Math.max(0, ...node.children.map(minimum));
  }
}
function total(items: tricks.Element[], widths: number[]): number {
  return items.reduce((n, _, i) => n + widths[i] + space(items, i), 0);
}
/** Widths for `items` in a row, the widest that can shrink giving way first;
 * more than `width` in all when their minimums are. */
function fit(items: tricks.Element[], width: number): number[] {
  const widths = items.map(item => Math.min(width, natural(item))),
    least = items.map(item => Math.min(width, minimum(item)));
  for (let over = total(items, widths) - width; over > 0; over--) {
    let widest = -1;
    widths.forEach((w, i) => {
      if (w > least[i] && w > (widths[widest] ?? 0)) widest = i;
    });
    if (widest < 0) break;
    widths[widest]--;
  }
  return widths;
}
/** Gaps give way first, then the longest text, and what still doesn't fit
 * goes on in the next line: a button is never left out. */
function rowLines(items: tricks.Element[], width: number): Line[] {
  if (!items.length) return [];
  const widths = fit(items, width);
  let free = width - total(items, widths);
  if (free >= 0) {
    let gaps = items.filter(item => item.kind === "gap").length;
    items.forEach((item, i) => {
      if (item.kind !== "gap") return;
      const share = Math.ceil(free / gaps--);
      widths[i] += share;
      free -= share;
    });
    return place_row(items, widths);
  }
  items = items.filter(item => item.kind !== "gap");
  const least = items.map(item => Math.min(width, minimum(item))),
    out: Line[] = [];
  let from = 0;
  for (let to = 1; to <= items.length; to++) {
    if (to < items.length && total(items.slice(from, to + 1), least.slice(from, to + 1)) <= width) continue;
    const row = items.slice(from, to);
    out.push(...place_row(row, fit(row, width)));
    from = to;
  }
  return out;
}
function place_row(items: tricks.Element[], widths: number[]): Line[] {
  const out: { kind: "row"; parts: Part[] }[] = [{ kind: "row", parts: [] }];
  let x = 0;
  items.forEach((item, i) => {
    x += space(items, i);
    lines(item, widths[i]).forEach((line, y) => {
      if (line.kind !== "row") return;
      out[y] ??= { kind: "row", parts: [] };
      out[y].parts.push(...line.parts.map(part => ({ ...part, x: x + part.x })));
    });
    x += widths[i];
  });
  return out;
}
export function layout(card: tricks.Card, inner: number): Layout {
  return { inner, lines: lines(card.content, inner) };
}
export function buttons(layout: Layout): Button[] {
  return layout.lines.flatMap((line, i) =>
    line.kind === "rule"
      ? []
      : line.parts.flatMap(part => (part.button ? [{ ...part.button, line: i, x: part.x, w: part.w }] : [])),
  );
}
/** Below `anchor`, the item's symbol, or at the top left of the panes'
 * `area` without one; null when the window is too small for cards. */
export function place(
  trick: string,
  card: tricks.Card,
  anchor: Rect | null,
  area: Rect,
  cols: number,
  rows: number,
): Card | null {
  if (cols < min_cols || rows < min_rows) return null;
  const head = trickUi.width(card.title) + (card.note ? trickUi.width(card.note) + 1 : 0) + 3,
    inner = Math.min(max_inner, cols - 6, Math.max(head, natural(card.content))),
    fitted = layout(card, inner),
    shown = Math.min(fitted.lines.length, max_lines - 1, rows - 5),
    w = inner + 4,
    h = shown + 3,
    x = anchor ? anchor.x : area.x + 1,
    y = anchor ? anchor.y + 1 : area.y + 1;
  return {
    trick,
    rect: new Rect(Math.max(0, Math.min(x, cols - 1 - w)), Math.max(0, Math.min(y, rows - h)), w, h),
    card,
    layout: fitted,
    shown,
    offset: 0,
    held: false,
    focus: null,
  };
}
export function hit(card: Card, x: number, y: number): Hit | null {
  const { rect } = card;
  if (!rect.contains(x, y)) return null;
  // The × takes the cells beside it too.
  if (y === rect.y + 1 && x >= rect.x + rect.w - 4 && x < rect.x + rect.w - 1) return { kind: "close" };
  const line = y - rect.y - 2;
  if (line >= 0 && line < card.shown)
    for (const button of buttons(card.layout)) {
      const at = rect.x + 2 + button.x;
      if (button.line === line + card.offset && x >= at && x < at + button.w)
        return { kind: "button", action: button.action, slot: button.slot };
    }
  return { kind: "card" };
}

let plain: string, frame: string, strong: string, faint: string, muted: string;
palette.derived(() => {
  const style = (fg: palette.Token, bold = false) => new palette.Style({ fg, bg: "surface", bold }).sgr();
  plain = style("text");
  frame = style("line");
  strong = style("strong", true);
  faint = style("faint");
  muted = style("muted");
});
/** The frame's top or bottom edge, saying how many lines are hidden past it. */
function edge(w: text.Writer, card: Card, y: number, [start, end]: string, more: string): void {
  const room = card.rect.w - 2,
    label = more && room > 6 ? text.ellipsis(` ${more} `, room - 2) : "";
  w.write(w.cup(y + 1, card.rect.x + 1) + frame + start);
  if (label) w.write("─" + muted + label + frame);
  w.write("─".repeat(room - (label ? 1 + text.displayWidth(label) : 0)) + end);
}
export function draw(w: text.Writer, card: Card, icons: trickUi.Icon[] | null, covered: number): void {
  const { rect, layout, offset, shown } = card,
    left = rect.x + 2,
    above = offset,
    below = layout.lines.length - offset - shown;
  const put = (x: number, y: number, style: string, spans: tricks.Span[], room: number, color: tricks.Color) => {
    w.write(w.cup(y + 1, x + 1) + style);
    trickUi.write(w, spans, room, icons ? { icons, x, y, covered } : undefined, color);
  };
  const blank = (y: number) => {
    w.write(w.cup(y + 1, rect.x + 1) + frame + "│" + plain);
    w.splat(" ", rect.w - 2);
    w.write(frame + "│");
  };
  const hidden = (remaining: number, up: boolean) =>
    remaining <= 0 ? "" : up ? i18n.t`↑ ${remaining} more` : i18n.t`↓ ${remaining} more`;
  edge(w, card, rect.y, "╭╮", hidden(above, true));
  blank(rect.y + 1);
  // The note gives way before the title.
  const room = layout.inner - 3,
    title = shorten(
      card.card.title.map(span => ({ ...span, bold: true })),
      room,
    ),
    title_w = trickUi.width(title),
    note_room = room - title_w - 1,
    note = card.card.note && note_room > 0 ? shorten(card.card.note, note_room) : [];
  put(left, rect.y + 1, strong, title, room, "strong");
  put(left + room - trickUi.width(note), rect.y + 1, faint, note, note_room, "faint");
  w.write(w.cup(rect.y + 2, left + layout.inner) + muted + "×");
  for (let i = 0; i < shown; i++) {
    const line = layout.lines[offset + i],
      y = rect.y + 2 + i;
    if (line.kind === "rule") {
      w.write(w.cup(y + 1, rect.x + 1) + frame + "├" + "─".repeat(rect.w - 2) + "┤");
      continue;
    }
    blank(y);
    for (const part of line.parts) {
      if (!part.button) {
        put(left + part.x, y, plain, part.spans, part.w, "text");
        continue;
      }
      const focused = card.focus === part.button.slot;
      w.write(w.cup(y + 1, left + part.x + 1) + plain + (focused ? "\x1b[7m" : "") + trickUi.fg("accent") + "[ ");
      trickUi.write(w, part.spans, part.w - 4, icons ? { icons, x: left + part.x + 2, y, covered } : undefined, "text");
      w.write(trickUi.fg("accent") + " ]" + (focused ? "\x1b[27m" : ""));
    }
  }
  edge(w, card, rect.y + rect.h - 1, "╰╯", hidden(below, false));
  w.write("\x1b[0m");
}
