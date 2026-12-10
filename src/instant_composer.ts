import type { Surface } from "./pane/surface";
import type { Provider } from "./providers";
import * as keys from "./keys";
import * as text_area from "./text_area";
import * as text from "./text";
import * as keyboard from "./keyboard";
import * as viewer_native from "./viewer_native";

/** A proposed draft, never application state. Only matching remote pixels confirm it. */
export interface Draft {
  text: string;
  cursor: number;
  goal?: number;
}
export interface Layout {
  lines: string[];
  cursor: { x: number; y: number };
  starts: number[];
}
export interface Composer {
  provider: Provider;
  top: number;
  height: number;
  width: number;
  left: number;
  box?: { bar_col: number; bar_len: number; pad: number; bot: number; anchor: "center" | "up"; block_top: number };
  lines: string[];
  cursor: { x: number; y: number };
  surface: Surface;
}

/** These adapters deliberately exclude Unicode line-breaking, rich input elements,
 * custom prompts and completion menus. A changed agent UI falls back to remote echo. */
export function inspect(surface: Surface, provider: Provider): Composer | null {
  if (provider !== "codex" && provider !== "claude" && provider !== "pi" && provider !== "opencode2") return null;
  const { cols } = surface;
  let cursor = surface.cursor;
  if (cols < 12 || (!cursor && provider !== "claude" && provider !== "pi")) return null;
  const rows = surface.lines.map(line => Bun.stripANSI(line));
  const rule = (row: string) => /^─{10,}$/.test(row.trim());
  const modal = /enter to (?:select|confirm|submit)|esc to cancel|\b(?:NORMAL|VISUAL|INSERT)\b/;

  if (provider === "pi") {
    const end = rows.findLastIndex(row => rule(row));
    if (end < 2) return null;
    const topRule = rows.slice(0, end).findLastIndex(row => rule(row));
    if (topRule < 0) return null;
    const top = topRule + 1;
    if (end <= top || end - top > 8) return null;
    cursor ??= paintedCaret(surface.lines, top, end, true);
    if (!cursor || cursor.y < top || cursor.y >= end || cursor.x < 0) return null;
    if (modal.test(rows.slice(end + 1).join("\n"))) return null;
    const width = cols - 1;
    if (cursor.x > width) return null;
    const lines = rows.slice(top, end).map(row => row.trimEnd());
    return {
      provider,
      top,
      height: end - top,
      width,
      left: 0,
      surface,
      lines,
      cursor: { x: cursor.x, y: cursor.y - top },
    };
  }

  if (provider === "opencode2") {
    if (cols < 20 || !cursor) return null;
    const bot = rows.findLastIndex(row => /^\s*╹▀{10,}/.test(row));
    if (bot < 4) return null;
    const barCol = rows[bot].indexOf("╹");
    const barLen = rows[bot].slice(barCol + 1).match(/^▀+/)?.[0].length ?? 0;
    if (barLen < 10) return null;
    const end = bot - 2;
    if (rows[bot - 1]?.[barCol] !== "┃" || rows[end]?.[barCol] !== "┃") return null;
    if (rows[end].slice(barCol + 1).trim()) return null;
    let topPad = end - 1;
    while (topPad > 0 && rows[topPad - 1]?.[barCol] === "┃") topPad--;
    if (rows[topPad]?.[barCol] !== "┃" || rows[topPad].slice(barCol + 1).trim()) return null;
    const top = topPad + 1;
    if (end <= top || end - top > 8) return null;
    const footerAfter = rows[bot - 1].slice(barCol + 1);
    const pad = footerAfter.trim() ? /^ */.exec(footerAfter)![0].length : 2;
    const left = barCol + 1 + pad;
    const width = barLen - 2 * pad;
    if (width < 8 || cursor.y < top || cursor.y >= end || cursor.x < left || cursor.x > left + width) return null;
    if (modal.test(rows.slice(bot + 1).join("\n"))) return null;
    for (let y = top; y < end; y++) {
      if (rows[y]?.[barCol] !== "┃") return null;
      if (rows[y].slice(barCol + 1, left) !== " ".repeat(pad)) return null;
    }
    const right = barCol + 1 + barLen - pad;
    const lines = rows.slice(top, end).map(row => row.slice(left, right).trimEnd());
    if (
      end === top + 1 &&
      cursor.y === top &&
      cursor.x === left &&
      lines[0].startsWith("Ask anything") &&
      styleAt(surface.lines[top], left) !== styleAt(surface.lines[top], left - 1)
    ) {
      lines[0] = "";
    }
    const blockTop = rows.findIndex(row => row.trim().length > 0);
    const centered = bot < surface.rows - 3 && blockTop >= 3;
    return {
      provider,
      top,
      height: end - top,
      width,
      left,
      box: {
        bar_col: barCol,
        bar_len: barLen,
        pad,
        bot,
        anchor: centered ? "center" : "up",
        block_top: blockTop,
      },
      surface,
      lines,
      cursor: { x: cursor.x - left, y: cursor.y - top },
    };
  }

  const prompt = provider === "codex" ? "› " : "❯\u00a0";
  let top = -1;
  for (let y = 0; y <= (cursor?.y ?? rows.length - 1); y++) if (rows[y]?.startsWith(prompt)) top = y;
  if (top < 1) return null;
  let end = top + 1;
  if (provider === "claude") {
    if (!rule(rows[top - 1])) return null;
    while (end < rows.length && !rule(rows[end])) end++;
    if (end === rows.length) return null;
  } else {
    if (rows[top - 1].trim()) return null;
    // The footer bounds the box even when hard newlines leave empty rows below
    // the caret. A blank row by itself is not necessarily the end of the draft.
    const footer = rows.findLastIndex(
      (row, i) => i > top + 1 && !rows[i - 1].trim() && /shortcuts|context left|tab to queue|GPT-|gpt-/.test(row),
    );
    if (footer < 0) return null;
    end = footer - 1;
  }
  if (end - top > 8) return null;
  cursor ??= paintedCaret(surface.lines, top, end);
  if (!cursor || cursor.y < top || cursor.y >= end || cursor.x < 2) return null;
  const footer = rows.slice(end).join("\n");
  if (modal.test(footer)) return null;
  const width = cols - (provider === "codex" ? 3 : 4);
  if (cursor.x > width + 2) return null;
  for (let y = top + 1; y < end; y++) if (!rows[y].startsWith("  ")) return null;
  const lines = rows.slice(top, end).map(row => row.slice(2).trimEnd());
  // A recognized empty placeholder is decoration, including when confirming edits.
  if (end === top + 1 && cursor.y === top && cursor.x === 2 && /\x1b\[2m/.test(surface.lines[top])) lines[0] = "";
  return {
    provider,
    top,
    height: end - top,
    width,
    left: 2,
    surface,
    lines,
    cursor: { x: cursor.x - 2, y: cursor.y - top },
  };
}

/** Claude and Pi hide the terminal cursor and paint one inverted cell in their
 * box. Surfaces serialize resolved colors, so inverse video appears as swapped RGBs. */
function paintedCaret(lines: string[], top: number, end: number, fullRow = false): Surface["cursor"] {
  let fg = "",
    bg = "";
  if (!fullRow) {
    const colors = /^\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m/.exec(lines[top]);
    if (!colors || colors[1] === colors[2]) return null;
    [fg, bg] = [colors[1], colors[2]];
  } else {
    let best = 0;
    for (let y = top; y < end; y++) {
      for (const run of lines[y].matchAll(/\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m([^\x1b]*)/g)) {
        if (run[1] === run[2]) continue;
        if (run[3].length > best) {
          best = run[3].length;
          [fg, bg] = [run[1], run[2]];
        }
      }
    }
    if (best < 2) return null;
  }
  let cursor: Surface["cursor"] = null;
  for (let y = top; y < end; y++) {
    for (const run of lines[y].matchAll(/\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m([^\x1b]*)/g)) {
      if (run[1] !== bg || run[2] !== fg) continue;
      // Selections, multiple highlights, and rich input are not a caret.
      if (cursor || !/^[\x20-\x7e]$/.test(run[3])) return null;
      cursor = { x: text.displayWidth(Bun.stripANSI(lines[y].slice(0, run.index))), y };
    }
  }
  return cursor;
}

export function seed(composer: Composer): Draft | null {
  if (composer.height !== 1) {
    if (composer.cursor.x > composer.width) return null;
    const rows = composer.lines.slice();
    const current = rows[composer.cursor.y];
    if (composer.cursor.x > current.length) rows[composer.cursor.y] = current.padEnd(composer.cursor.x, " ");
    const value = rows.join("\n");
    if (!plain(value) || /[\[\]]/.test(value)) return null;
    const draft = locate(composer, value);
    if (!draft) return null;
    // Short rows can prove hard breaks. If either soft join produces the same
    // pixels, keep waiting for a known draft instead of guessing its newlines.
    for (let row = 1; row < rows.length; row++) {
      for (const separator of ["", " "]) {
        const lines = rows.slice();
        lines.splice(row - 1, 2, lines[row - 1] + separator + lines[row]);
        const joined = wrap({ text: lines.join("\n"), cursor: 0 }, composer.width, composer.provider);
        if (sameLines(composer, joined)) return null;
      }
    }
    return draft;
  }
  const line = composer.lines[0],
    cursor = composer.cursor.x;
  // Never erase an unrecognized placeholder or arbitrary text after the caret.
  if (cursor === 0 && line) return null;
  if (cursor > composer.width || !plain(line) || /[\[\]]/.test(line)) return null;
  return { text: cursor > line.length ? line.padEnd(cursor, " ") : line, cursor };
}

/** Recover a moved caret without reconstructing known hard breaks from pixels. */
export function locate(composer: Composer, value: string): Draft | null {
  const layout = wrap({ text: value, cursor: 0 }, composer.width, composer.provider);
  if (!sameLines(composer, layout)) return null;
  const cursor = layout.starts[composer.cursor.y] + composer.cursor.x;
  const draft = { text: value, cursor };
  if (cursor > value.length || !matches(composer, draft)) return null;
  // Hanging spaces can put several logical offsets at the same cell.
  for (const neighbor of [cursor - 1, cursor + 1])
    if (neighbor >= 0 && neighbor <= value.length && matches(composer, { text: value, cursor: neighbor })) return null;
  return draft;
}

function sameLines(composer: Composer, layout: Layout): boolean {
  return layout.lines.length === composer.lines.length && layout.lines.every((line, i) => line === composer.lines[i]);
}

/** Ghostty translates the pane's keyboard protocol to the editor's legacy keys. */
export function input(data: string): string {
  const decoded = keyboard.decode(data);
  return decoded ? viewer_native.encodeKey(null, decoded) : data;
}

function plain(value: string): boolean {
  return /^[\x20-\x7e\n]*$/.test(value) && !/^[!/]/.test(value);
}

/** A completion token only suspends preview while the caret is in that token. */
export function predictable(draft: Draft): boolean {
  const before = draft.text.slice(0, draft.cursor);
  const start = Math.max(before.lastIndexOf(" "), before.lastIndexOf("\n")) + 1;
  return plain(draft.text) && !/[@$]/.test(draft.text[start] ?? "");
}

/** The agents' ordinary ASCII word wrapping, including an insertion row at the edge. */
export function wrap(draft: Draft, width: number, provider: Provider = "codex"): Layout {
  if (draft.text.includes("\n")) {
    const lines: string[] = [],
      starts: number[] = [];
    let offset = 0,
      cursor = { x: 0, y: 0 };
    for (const paragraph of draft.text.split("\n")) {
      const part = wrap(
        { text: paragraph, cursor: Math.max(0, Math.min(paragraph.length, draft.cursor - offset)) },
        width,
        provider,
      );
      if (draft.cursor >= offset) cursor = { x: part.cursor.x, y: lines.length + part.cursor.y };
      lines.push(...part.lines);
      starts.push(...part.starts.map(start => offset + start));
      offset += paragraph.length + 1;
    }
    return { lines, cursor, starts };
  }
  const starts: number[] = [0];
  let start = 0;
  let carry = 0;
  while (draft.text.length - start > width - carry || (provider === "codex" && draft.text.length - start === width)) {
    const room = width - carry;
    const limit = start + room;
    let next = limit;
    let nextCarry = 0;
    if (draft.text.length > limit && draft.text[limit] !== " ") {
      const space = draft.text.lastIndexOf(" ", limit - 1);
      const wordEnd = draft.text.indexOf(" ", space + 1);
      const wordLength = (wordEnd < 0 ? draft.text.length : wordEnd) - space - 1;
      if (space >= start && draft.text.slice(start, space).trim() && (provider === "codex" || wordLength <= room))
        next = space + 1;
    } else if (provider === "claude" && draft.text[limit] === " ") {
      // Claude's wrapper counts an overflowing separator toward the next row's budget before trimming it.
      nextCarry = 1;
    }
    // Interior separators hang at the word break; trailing spaces remain editable,
    // except a Claude space that overflows a full row hangs at the break.
    if (draft.text.slice(next).trim()) while (draft.text[next] === " ") next++;
    else if (provider === "claude" && next === limit && draft.text[next] === " ") next++;
    starts.push(next);
    start = next;
    carry = nextCarry;
    if (start >= draft.text.length) break;
  }
  let row = 0;
  for (let i = 1; i < starts.length; i++) if (starts[i] <= draft.cursor) row = i;
  // Both agents hang overflowing separators at the following row's first column.
  if (row + 1 < starts.length && draft.cursor - starts[row] >= width) row++;
  return {
    starts,
    lines: starts.map((at, i) =>
      draft.text
        .slice(at, starts[i + 1])
        .slice(0, width)
        .trimEnd(),
    ),
    cursor: { x: Math.max(0, Math.min(provider === "codex" ? width - 1 : width, draft.cursor - starts[row])), y: row },
  };
}

/** The text box edit `data` asks for; undefined for text and unknown keys. */
export function operation(data: string, multiline = true): text_area.Edit | undefined {
  return decodedOperation(input(data), multiline);
}
function decodedOperation(data: string, multiline: boolean): text_area.Edit | undefined {
  const key = keys.parse(data);
  return (data === "\n" || key === "ctrl_j") && multiline
    ? "newline"
    : key
      ? text_area.key_edits[key]
      : data.length === 1
        ? text_area.byte_edits[data.charCodeAt(0)]
        : undefined;
}

export function edit(
  draft: Draft,
  data: string,
  multiline = true,
  geometry?: Pick<Composer, "width" | "provider">,
): Draft | null {
  data = input(data);
  const operation = decodedOperation(data, multiline);
  const area = new text_area.TextArea(draft.text, multiline);
  area.caret = draft.cursor;
  area.width = 2049;
  if (operation) {
    if (operation === "up" || operation === "down") {
      if (!multiline || !geometry || !predictable(draft)) return null;
      const layout = wrap(draft, geometry.width, geometry.provider);
      const row = layout.cursor.y + (operation === "up" ? -1 : 1);
      if (row < 0 || row >= layout.lines.length) {
        if (layout.lines.length === 1 && operation === "up") return null; // May navigate prompt history.
        // Apps discard the desired column when movement hits a vertical boundary.
        return {
          text: draft.text,
          cursor: geometry.provider === "claude" ? draft.cursor : row < 0 ? 0 : draft.text.length,
        };
      }
      const goal = draft.goal ?? layout.cursor.x;
      return { text: draft.text, cursor: layout.starts[row] + Math.min(layout.lines[row].length, goal), goal };
    }
    if (
      multiline &&
      geometry?.provider === "claude" &&
      ["line_start", "line_backspace", "line_delete"].includes(operation)
    ) {
      const layout = wrap(draft, geometry.width, geometry.provider);
      const row = layout.cursor.y;
      const start = layout.starts[row];
      // Include spaces hanging at a soft wrap, but not a hard newline.
      const next = layout.starts[row + 1] ?? draft.text.length;
      const end = layout.starts[row + 1] !== undefined && draft.text[next - 1] === "\n" ? next - 1 : next;
      switch (operation) {
        case "line_start":
          return { text: draft.text, cursor: start };
        case "line_backspace": {
          const from =
            start === draft.cursor
              ? start > 0 && draft.text[start - 1] === "\n"
                ? start - 1
                : (layout.starts[row - 1] ?? 0)
              : start;
          return { text: draft.text.slice(0, from) + draft.text.slice(draft.cursor), cursor: from };
        }
        case "line_delete": {
          const to = end === draft.cursor ? Math.min(draft.text.length, end + 1) : end;
          return { text: draft.text.slice(0, draft.cursor) + draft.text.slice(to), cursor: draft.cursor };
        }
      }
    }
    // Selection and history need application state that is not present in a draft.
    if (operation.startsWith("select_") || ["cut", "up", "down"].includes(operation)) return null;
    if (operation === "newline" && !multiline) return null;
    if (multiline && operation !== "backspace" && !predictable(draft)) return null;
    if (
      (geometry?.provider === "opencode2" || geometry?.provider === "pi") &&
      operation === "word_backspace" &&
      draft.cursor > 0 &&
      draft.text[draft.cursor - 1] === "\n"
    ) {
      return {
        text: draft.text.slice(0, draft.cursor - 1) + draft.text.slice(draft.cursor),
        cursor: draft.cursor - 1,
      };
    }
    area.apply(operation);
    if (geometry?.provider === "codex" && area.caret === draft.cursor) {
      if (operation === "line_start" && draft.cursor > 0) {
        const prev = draft.text.lastIndexOf("\n", draft.cursor - 2);
        area.caret = prev < 0 ? 0 : prev + 1;
      }
      if (operation === "line_end" && draft.cursor < draft.text.length) {
        const next = draft.text.indexOf("\n", draft.cursor + 1);
        area.caret = next < 0 ? draft.text.length : next;
      }
    }
    if (geometry?.provider === "opencode2" && area.caret === draft.cursor) {
      if (operation === "line_start" && draft.cursor > 0 && draft.text[draft.cursor - 1] === "\n")
        area.caret = draft.cursor - 1;
      if (operation === "line_end" && draft.cursor < draft.text.length && draft.text[draft.cursor] === "\n")
        area.caret = draft.cursor + 1;
    }
    if (
      geometry?.provider === "opencode2" &&
      operation === "word_backspace" &&
      area.caret > 0 &&
      area.text[area.caret - 1] === "\n" &&
      draft.text.slice(area.caret, draft.cursor).trim() !== ""
    ) {
      area.text = area.text.slice(0, area.caret - 1) + area.text.slice(area.caret);
      area.caret--;
    }
  } else {
    if (!/^[\x20-\x7e]+$/.test(data)) return null;
    area.insert(data);
  }
  return area.text.length <= 2048 && (multiline ? plain(area.text) : /^[\x20-\x7e]*$/.test(area.text))
    ? { text: area.text, cursor: area.caret }
    : null;
}

export function matches(composer: Composer, draft: Draft): boolean {
  const layout = wrap(draft, composer.width, composer.provider);
  return (
    layout.cursor.x === composer.cursor.x &&
    layout.cursor.y === composer.cursor.y &&
    layout.lines.length === composer.lines.length &&
    layout.lines.every((line, i) => line === composer.lines[i])
  );
}

/** Grow the native input box without writing predicted text into the real terminal. */
export function project(composer: Composer, draft: Draft): Surface | null {
  // URL and hyphenation breakpoints differ between provider versions.
  if (draft.text.length >= composer.width && /[-/\\]/.test(draft.text)) return null;
  const layout = wrap(draft, composer.width, composer.provider);
  if (layout.lines.length > 8) return null;
  const { surface, provider } = composer;
  const lines = surface.lines.slice();
  const delta = layout.lines.length - composer.height;
  let top = composer.top;
  const style = leadingStyle(surface.lines[composer.top]);
  const blank = style + " ".repeat(surface.cols) + "\x1b[0m";
  if (provider === "pi") {
    const painted = !surface.cursor && composer.cursor.y === 0 && composer.cursor.x === 0;
    const ink = styleAt(surface.lines[composer.top], painted ? 1 : 0) + "\x1b[22m";
    const piBlank = ink + " ".repeat(surface.cols) + "\x1b[0m";
    const header = top - 1;
    if (header < 0 || header - delta < 0) return null;
    if (delta > 0 && lines.slice(header - delta, header).some(row => Bun.stripANSI(row).trim())) return null;
    const topRule = lines[header];
    for (let y = Math.min(header, header - delta); y < top + composer.height; y++) lines[y] = piBlank;
    top -= delta;
    lines[top - 1] = topRule;
    for (const [i, line] of layout.lines.entries()) lines[top + i] = ink + line.padEnd(surface.cols) + "\x1b[0m";
    return { ...surface, lines, cursor: { x: layout.cursor.x, y: top + layout.cursor.y } };
  }
  if (provider === "opencode2") {
    const box = composer.box!;
    const prefix = prefixCells(surface.lines[composer.top], composer.left);
    const ink = styleAt(surface.lines[composer.top], composer.left - 1) + "\x1b[22m";
    const suffix = suffixFrom(surface.lines[composer.top], box.bar_col + 1 + box.bar_len);
    const innerWidth = box.bar_len - box.pad;
    if (delta !== 0) {
      const topPad = composer.top - 1;
      const botStart = composer.top + composer.height;
      if (box.anchor === "up") {
        if (topPad - delta < 0) return null;
        if (delta > 0 && lines.slice(topPad - delta, topPad).some(row => Bun.stripANSI(row).trim())) return null;
        const padLine = lines[topPad];
        const fill = emptyRow(lines[Math.max(0, topPad - 1)], surface.cols);
        for (let y = Math.min(topPad, topPad - delta); y < botStart; y++) lines[y] = fill;
        top -= delta;
        lines[top - 1] = padLine;
      } else {
        const tailEnd = Math.min(surface.rows, box.bot + 2);
        const free = box.block_top + Math.max(0, surface.rows - tailEnd);
        const shiftUp = Math.floor(free / 2) - Math.floor((free - delta) / 2);
        const shiftDown = delta - shiftUp;
        if (box.block_top - shiftUp < 0 || tailEnd + shiftDown > surface.rows) return null;
        const head = lines.slice(box.block_top, composer.top);
        const tail = lines.slice(botStart, tailEnd);
        const fill = emptyRow(lines[0], surface.cols);
        const clearStart = Math.min(box.block_top, box.block_top - shiftUp);
        const clearEnd = Math.max(tailEnd, tailEnd + shiftDown);
        for (let y = clearStart; y < clearEnd; y++) lines[y] = fill;
        for (let i = 0; i < head.length; i++) lines[box.block_top - shiftUp + i] = head[i];
        top = composer.top - shiftUp;
        for (let i = 0; i < tail.length; i++) lines[botStart + shiftDown + i] = tail[i];
      }
    }
    for (const [i, line] of layout.lines.entries()) lines[top + i] = prefix + ink + line.padEnd(innerWidth) + suffix;
    return { ...surface, lines, cursor: { x: layout.cursor.x + composer.left, y: top + layout.cursor.y } };
  }
  // The draft's own color, not the prompt's; Claude paints its caret over the first cell of an empty box.
  const painted = !surface.cursor && composer.cursor.y === 0 && composer.cursor.x === 0;
  const ink = styleAt(surface.lines[composer.top], painted ? 3 : 2) + "\x1b[22m";
  if (provider === "claude") {
    // Claude anchors its lower border. Preserve the transcript above the effort row.
    const header = top - 2;
    if (header < 0 || header - delta < 0) return null;
    if (delta > 0 && lines.slice(header - delta, header).some(row => Bun.stripANSI(row).trim())) return null;
    const heading = lines.slice(header, top);
    for (let y = Math.min(header, header - delta); y < top + composer.height; y++) lines[y] = blank;
    top -= delta;
    for (let i = 0; i < heading.length; i++) lines[top - 2 + i] = heading[i];
  } else {
    const empty = (row: string | undefined) => !Bun.stripANSI(row ?? "").trim();
    const tail = lines.slice(top + composer.height);
    let last = tail.length - 1;
    while (last >= 0 && empty(tail[last])) last--;
    const free = tail.length - 1 - last;
    if (free > 1) {
      // With room below, the box grows down until the footer meets the bottom.
      const shift = Math.max(0, delta - free);
      if (top - shift < 1) return null;
      lines.splice(0, shift);
      top -= shift;
    } else {
      // A footer at the bottom stays: the box grows up into the blank rows
      // above it, then scrolls the transcript. Shrinking leaves a short
      // transcript where it is and brings back a scrolled one's rows, which
      // this screen doesn't have.
      let gap = 0;
      while (top - 2 - gap >= 0 && empty(lines[top - 2 - gap])) gap++;
      const loose = top - 2 - gap < 0 || gap >= 2;
      if (top - delta < 1) return null;
      if (delta > 0) {
        const taken = loose ? Math.min(delta, top - 2 - gap < 0 ? gap : gap - 1) : 0;
        lines.splice(top - 1 - taken, taken);
        lines.splice(0, delta - taken);
      } else if (delta < 0) {
        const added = Array.from({ length: -delta }, () => emptyRow(lines[Math.max(0, top - 2)], surface.cols));
        lines.splice(loose ? top - 1 : 0, 0, ...added);
      }
      top -= delta;
    }
    lines.splice(top, composer.height, ...layout.lines.map(() => blank));
    while (lines.length < surface.rows) lines.push(emptyRow(surface.lines[surface.rows - 1], surface.cols));
    lines.length = surface.rows;
  }
  for (const [i, line] of layout.lines.entries()) {
    const prefix = i === 0 ? prefixCells(surface.lines[composer.top], 2) : ink + "  ";
    lines[top + i] = prefix + ink + line.padEnd(surface.cols - 2) + "\x1b[0m";
  }
  return { ...surface, lines, cursor: { x: layout.cursor.x + 2, y: top + layout.cursor.y } };
}

function leadingStyle(line: string): string {
  return line.match(/^\x1b\[[0-9;]*m/)?.[0] ?? "\x1b[0m";
}
/** An empty row in `line`'s leading style. */
function emptyRow(line: string, cols: number): string {
  return leadingStyle(line) + " ".repeat(cols) + "\x1b[0m";
}
/** The renditions in effect at cell `column` of `line`, from its last reset. */
function styleAt(line: string, column: number): string {
  let style = "",
    cells = 0;
  for (const [token] of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    if (token.startsWith("\x1b")) {
      style = /^\x1b\[0?[;m]/.test(token) ? token : style + token;
      continue;
    }
    if (cells === column) break;
    cells += text.displayWidth(token);
  }
  return style || "\x1b[0m";
}

function prefixCells(line: string, count: number): string {
  let prefix = "",
    cells = 0;
  for (const [token] of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    prefix += token;
    if (!token.startsWith("\x1b")) {
      cells += text.displayWidth(token);
      if (cells >= count) break;
    }
  }
  return prefix;
}

function suffixFrom(line: string, column: number): string {
  let style = "",
    cells = 0;
  for (const match of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    const token = match[0];
    if (token.startsWith("\x1b")) {
      style = /^\x1b\[0?[;m]/.test(token) ? token : style + token;
      continue;
    }
    if (cells >= column) return (style || "\x1b[0m") + line.slice(match.index);
    cells += text.displayWidth(token);
  }
  return "\x1b[0m";
}
