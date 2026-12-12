//! Frosted color-and-braille overlay drawn over Manage agents while an external
//! tool owns the account inventory (`--readonly <name>`).
import * as i18n from "./i18n";
import { Rect } from "./layout";
import * as palette from "./palette";
import { Writer, codepointWidth, displayWidth, ellipsis } from "./text";

type Cell = {
  ch: string;
  fg: palette.Rgb;
  bg: palette.Rgb;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  width: number;
};

export type Layout = {
  inner: Rect;
  core: Rect;
  button: Rect;
  headingY: number;
  detailLines: string[];
  detailY: number;
  note: string;
  noteIsError: boolean;
  noteY: number | null;
  buttonLabel: string;
  buttonKey: string;
  compactButton: boolean;
  headingPrefix: string;
  headingOwner: string;
};

const braille_dots = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80] as const;

function hash(x: number, y: number, salt = 0): number {
  let h = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic braille glyph with `dots` lit bits (1..8) for cell `(x, y)`. */
function braille(x: number, y: number, dots: number): string {
  const count = Math.max(1, Math.min(8, dots));
  let bits = 0;
  const order = [...braille_dots];
  let seed = hash(x, y, count);
  for (let i = order.length - 1; i > 0; i--) {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (let i = 0; i < count; i++) bits |= order[i];
  return String.fromCodePoint(0x2800 + bits);
}

function attachCombining(row: Cell[] | undefined, col: number, ch: string): void {
  if (!row) return;
  const prev = row[col - 1]?.width ? row[col - 1] : row[col - 2];
  if (prev && prev.width > 0) prev.ch += ch;
}

/** Parse CUP/SGR ANSI emitted by `agent_manager` into a cell grid covering `box`. */
function capture(ansi: string, box: Rect): Cell[][] {
  const baseFg = palette.colors.text;
  const baseBg = palette.colors.surface;
  const cells: Cell[][] = Array.from({ length: box.h }, () =>
    Array.from({ length: box.w }, () => ({
      ch: " ",
      fg: baseFg,
      bg: baseBg,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      width: 1,
    })),
  );
  let x = 0,
    y = 0,
    fg = baseFg,
    bg = baseBg,
    bold = false,
    italic = false,
    underline = false,
    strike = false;

  for (const part of ansi.matchAll(/\x1b\[[0-?]*[ -/]*[@-~]|[^\x1b]+/g)) {
    const value = part[0];
    if (value.startsWith("\x1b[")) {
      const cmd = value.at(-1);
      const body = value.slice(2, -1);
      if (cmd === "H") {
        const [row = 1, col = 1] = body.split(";").map(Number);
        x = col - 1 - box.x;
        y = row - 1 - box.y;
      } else if (cmd === "m") {
        const nums = body === "" ? [0] : body.split(";").map(Number);
        for (let i = 0; i < nums.length; i++) {
          const n = nums[i];
          if (n === 0) {
            fg = baseFg;
            bg = baseBg;
            bold = false;
            italic = false;
            underline = false;
            strike = false;
          } else if (n === 1) bold = true;
          else if (n === 22) bold = false;
          else if (n === 3) italic = true;
          else if (n === 23) italic = false;
          else if (n === 4) underline = true;
          else if (n === 24) underline = false;
          else if (n === 9) strike = true;
          else if (n === 29) strike = false;
          else if (n === 39) fg = baseFg;
          else if (n === 49) bg = baseBg;
          else if (n === 38 && nums[i + 1] === 2 && i + 4 < nums.length) {
            fg = [nums[i + 2], nums[i + 3], nums[i + 4]];
            i += 4;
          } else if (n === 48 && nums[i + 1] === 2 && i + 4 < nums.length) {
            bg = [nums[i + 2], nums[i + 3], nums[i + 4]];
            i += 4;
          }
        }
      }
      continue;
    }
    for (const ch of value) {
      const width = codepointWidth(ch.codePointAt(0)!);
      if (width === 0) {
        attachCombining(cells[y], x, ch);
        continue;
      }
      if (cells[y] && x >= 0 && x + width <= box.w) {
        cells[y][x] = { ch, fg, bg, bold, italic, underline, strike, width };
        if (width === 2) cells[y][x + 1] = { ch: "", fg, bg, bold, italic, underline, strike, width: 0 };
      }
      x += width;
    }
  }
  return cells;
}

function wrapChars(text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const width = Math.max(0, codepointWidth(ch.codePointAt(0)!));
    if (used + width > maxWidth && line) {
      if (lines.length + 1 >= maxLines) {
        lines.push(ellipsis(line + chars.slice(i).join(""), maxWidth));
        return lines;
      }
      lines.push(line);
      line = ch;
      used = width;
    } else {
      line += ch;
      used += width;
    }
  }
  if (line) lines.push(ellipsis(line, maxWidth));
  return lines;
}

function wrap(text: string, maxWidth: number, maxLines: number): string[] {
  if (maxWidth <= 0 || maxLines <= 0) return [];
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return wrapChars(text.trim(), maxWidth, maxLines);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (displayWidth(candidate) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) {
      if (lines.length + 1 >= maxLines) {
        lines.push(ellipsis(candidate, maxWidth));
        return lines;
      }
      lines.push(line);
      if (displayWidth(word) > maxWidth) {
        const rest = wrapChars(word, maxWidth, maxLines - lines.length);
        lines.push(...rest);
        return lines;
      }
      line = word;
    } else {
      const rest = wrapChars(word, maxWidth, maxLines - lines.length);
      lines.push(...rest);
      if (lines.length >= maxLines) return lines;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function sanitize(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim();
}

export function layout(b: Rect, rawOwner: string, framed = true, rawError = ""): Layout {
  const owner = sanitize(rawOwner) || "external tool";
  const error = sanitize(rawError);
  const left = framed ? 1 : 0;
  const right = framed ? b.w - 2 : b.w - 1;
  const top = 1;
  const bottom = framed ? b.h - 2 : b.h - 1;
  const iw = Math.max(1, right - left + 1);
  const ih = Math.max(1, bottom - top + 1);
  const inner = new Rect(b.x + left, b.y + top, iw, ih);

  const maxTextW = Math.max(1, Math.min(iw - 2, 56));
  const fullPrefix = i18n.t`Agents are managed by `;
  const shortPrefix = i18n.t`Managed by `;
  let headingPrefix = fullPrefix;
  let headingOwner = owner;
  if (displayWidth(fullPrefix) + displayWidth(owner) > maxTextW) {
    if (displayWidth(shortPrefix) + 2 <= maxTextW) {
      headingPrefix = shortPrefix;
      headingOwner = ellipsis(owner, Math.max(1, maxTextW - displayWidth(shortPrefix)));
    } else {
      headingPrefix = "";
      headingOwner = ellipsis(owner, maxTextW);
    }
  }
  const headingW = displayWidth(headingPrefix) + displayWidth(headingOwner);

  const detailText = i18n.t`Corgi won't save changes while ${owner} is active.`;
  const detailLines = ih >= 9 ? wrap(detailText, maxTextW, ih >= 12 ? 2 : 1) : [];

  const fullBtnLabel = i18n.t`Override and unlock`;
  const shortBtnLabel = i18n.t`Override`;
  const buttonKey = "↵";
  const keyChrome = displayWidth(buttonKey) + 6; // " ↵  <label> "
  const compactButton = iw < keyChrome + 2;
  let buttonLabel: string;
  let buttonW: number;
  if (compactButton) {
    buttonLabel = ellipsis(shortBtnLabel, Math.max(1, iw - 2));
    buttonW = Math.min(iw, displayWidth(buttonLabel) + 2);
  } else {
    const rawLabel = displayWidth(fullBtnLabel) + keyChrome <= maxTextW ? fullBtnLabel : shortBtnLabel;
    buttonLabel = ellipsis(rawLabel, Math.max(1, iw - keyChrome));
    buttonW = Math.min(iw, displayWidth(buttonLabel) + keyChrome);
  }

  const noteText = error || i18n.t`Unlocks Corgi edits until the next --readonly import`;
  const noteIsError = Boolean(error);
  const showNote = noteIsError ? ih >= 5 : ih >= 11 && iw >= 34;
  const note = showNote ? ellipsis(noteText, maxTextW) : "";

  const gapBeforeButton = ih >= 1 + detailLines.length + 2 + (note ? 1 : 0) ? 1 : 0;
  const gapBeforeNote = note && ih >= 1 + detailLines.length + gapBeforeButton + 3 ? 1 : 0;
  const blockH = 1 + detailLines.length + gapBeforeButton + 1 + (note ? gapBeforeNote + 1 : 0);
  const startY = inner.y + Math.max(0, Math.floor((ih - blockH) / 2));
  const headingY = startY;
  const detailY = headingY + 1;
  const buttonY = Math.min(inner.y + ih - 1, detailY + detailLines.length + gapBeforeButton);
  const noteY = note && buttonY + gapBeforeNote + 1 < inner.y + ih ? buttonY + gapBeforeNote + 1 : null;

  const contentW = Math.max(
    headingW,
    buttonW,
    ...detailLines.map(displayWidth),
    noteY !== null ? displayWidth(note) : 0,
  );
  const padX = Math.min(4, Math.max(1, Math.floor((iw - contentW) / 4)));
  const padY = ih >= blockH + 4 ? 2 : ih >= blockH + 2 ? 1 : 0;
  const coreW = Math.min(iw, contentW + padX * 2);
  const coreH = Math.min(ih, blockH + padY * 2);
  const coreX = inner.x + Math.floor((iw - coreW) / 2);
  const coreY = Math.max(inner.y, Math.min(inner.y + ih - coreH, startY - padY));
  const buttonX = inner.x + Math.floor((iw - buttonW) / 2);

  return {
    inner,
    core: new Rect(coreX, coreY, coreW, coreH),
    button: new Rect(buttonX, buttonY, buttonW, 1),
    headingY,
    detailLines,
    detailY,
    note: noteY !== null ? note : "",
    noteIsError,
    noteY,
    buttonLabel,
    buttonKey,
    compactButton,
    headingPrefix,
    headingOwner,
  };
}

function sameRgb(a: palette.Rgb | null, b: palette.Rgb): boolean {
  return a !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function writeText(
  cells: Cell[][],
  box: Rect,
  x: number,
  y: number,
  text: string,
  fg: palette.Rgb,
  bg: palette.Rgb,
  bold: boolean,
): number {
  const row = y - box.y;
  let col = x - box.x;
  if (row < 0 || row >= box.h) return x;
  for (const ch of text) {
    const width = codepointWidth(ch.codePointAt(0)!);
    if (width === 0) {
      attachCombining(cells[row], col, ch);
      continue;
    }
    if (col >= 0 && col + width <= box.w) {
      cells[row][col] = { ch, fg, bg, bold, italic: false, underline: false, strike: false, width };
      if (width === 2)
        cells[row][col + 1] = { ch: "", fg, bg, bold, italic: false, underline: false, strike: false, width: 0 };
    }
    col += width;
  }
  return box.x + col;
}

/** Button palette tokens derived from the active theme, maintaining >= 4.5:1 text contrast. */
export function buttonColors(focused: boolean, hovered: boolean) {
  const veil = palette.mix(palette.colors.surface, palette.colors.bg, 58);
  return {
    veil,
    btnBg: palette.mix(veil, palette.colors.warm, hovered ? 26 : focused ? 18 : 12),
    keyBg: palette.mix(veil, palette.colors.warm, hovered ? 34 : focused ? 24 : 16),
    btnFg: hovered || focused ? palette.colors.strong : palette.colors.text,
    keyFg: palette.colors.strong,
  };
}

/** Draw `rawAnsi` with a frosted color-and-braille fade into the centered readonly overlay. */
export function draw(
  w: Writer,
  rawAnsi: string,
  b: Rect,
  owner: string,
  options: { framed?: boolean; focused?: boolean; hovered?: boolean; error?: string } = {},
): void {
  const framed = options.framed !== false;
  const focused = options.focused !== false;
  const hovered = options.hovered === true;
  const cells = capture(rawAnsi, b);
  const lay = layout(b, owner, framed, options.error ?? "");

  const { veil, btnBg, keyBg, btnFg, keyFg } = buttonColors(focused, hovered);
  const mistFg = palette.colors.line;

  const rx = Math.max(10, Math.min(24, Math.floor(lay.inner.w * 0.3)));
  const ry = Math.max(4, Math.min(8, Math.floor(lay.inner.h * 0.42)));

  const left = lay.inner.x - b.x;
  const right = left + lay.inner.w - 1;
  const top = lay.inner.y - b.y;
  const bottom = top + lay.inner.h - 1;
  const coreLeft = lay.core.x - b.x;
  const coreRight = coreLeft + lay.core.w - 1;
  const coreTop = lay.core.y - b.y;
  const coreBottom = coreTop + lay.core.h - 1;

  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) {
      const cell = cells[row][col];
      const dx = Math.max(coreLeft - col, 0, col - coreRight);
      const dy = Math.max(coreTop - row, 0, row - coreBottom);
      const dist = Math.hypot(dx / rx, dy / ry);
      const s = Math.max(0, 1 - dist);
      const closeness = s * s * (3 - 2 * s);

      const bgMix = Math.round(44 + 56 * closeness);
      const nextBg = palette.mix(cell.bg, veil, bgMix);

      if (dx === 0 && dy === 0) {
        // Never leave a wide glyph's first cell straddling into the cleared core.
        if (col === coreLeft && cell.width === 0 && col - 1 >= left && cells[row][col - 1].width === 2) {
          cells[row][col - 1] = {
            ...cells[row][col - 1],
            ch: braille(col - 1, row, 1),
            width: 1,
          };
        }
        cells[row][col] = {
          ch: " ",
          fg: palette.colors.text,
          bg: veil,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          width: 1,
        };
        continue;
      }

      if (cell.width === 0) {
        // Continuation cell of a wide glyph whose lead cell sits to the left.
        const lead = cells[row][col - 1];
        if (lead && lead.width === 2) {
          cell.bg = nextBg;
          cell.fg = lead.fg;
          continue;
        }
        cells[row][col] = {
          ch: " ",
          fg: veil,
          bg: nextBg,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          width: 1,
        };
        continue;
      }

      const hasInk = cell.ch !== " " && cell.ch !== "";
      const jitter = ((hash(col, row, 31) % 100) / 100 - 0.5) * 0.16;
      const dissolved = Math.max(0, Math.min(1, closeness + jitter));
      if (hasInk) {
        if (dissolved < 0.28) {
          // Outer zone: real background text stays legible, softly dimmed behind the veil.
          const fgMix = Math.round(52 + 48 * closeness);
          cell.fg = palette.mix(cell.fg, veil, fgMix);
          cell.bg = nextBg;
          cell.bold = false;
        } else if (dissolved < 0.84) {
          // Dissolve zone: background text breaks organically into sparser, quieter braille dots.
          const p = (dissolved - 0.28) / 0.56;
          const dots = Math.max(1, Math.round(4 - 3 * p));
          const fgMix = Math.round(62 + 32 * closeness);
          const nextFg = palette.mix(cell.fg, veil, fgMix);
          const wide = cell.width === 2;
          cells[row][col] = {
            ch: braille(col, row, dots),
            fg: nextFg,
            bg: nextBg,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            width: 1,
          };
          if (wide && col + 1 <= right) {
            cells[row][col + 1] = {
              ch: braille(col + 1, row, dots),
              fg: nextFg,
              bg: nextBg,
              bold: false,
              italic: false,
              underline: false,
              strike: false,
              width: 1,
            };
          }
        } else {
          // Immediate cushion around the overlay core: clear space or faint single mist dot.
          const dot = hash(col, row, 19) % 6 === 0;
          cells[row][col] = {
            ch: dot ? braille(col, row, 1) : " ",
            fg: palette.mix(mistFg, veil, 88),
            bg: nextBg,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            width: 1,
          };
          if (cell.width === 2 && col + 1 <= right) {
            cells[row][col + 1] = {
              ch: " ",
              fg: veil,
              bg: nextBg,
              bold: false,
              italic: false,
              underline: false,
              strike: false,
              width: 1,
            };
          }
        }
      } else {
        // Blank background cells get a delicate frosted braille stipple in the transition halo.
        const mistBand = closeness >= 0.22 && closeness <= 0.88;
        const density = mistBand ? Math.round(3 + (1 - closeness) * 2) : 0;
        const showDot = mistBand && hash(col, row, 7) % (density + 2) === 0;
        const dotCount = closeness > 0.55 ? 1 : 2;
        cells[row][col] = {
          ch: showDot ? braille(col, row, dotCount) : " ",
          fg: palette.mix(mistFg, veil, Math.round(78 + 16 * closeness)),
          bg: nextBg,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          width: 1,
        };
      }
    }
  }

  // Paint the bold, high-contrast overlay content onto the cleared core.
  const headingW = displayWidth(lay.headingPrefix) + displayWidth(lay.headingOwner);
  const headingX = lay.inner.x + Math.floor((lay.inner.w - headingW) / 2);
  const ownerX = writeText(cells, b, headingX, lay.headingY, lay.headingPrefix, palette.colors.strong, veil, true);
  writeText(cells, b, ownerX, lay.headingY, lay.headingOwner, palette.colors.warm, veil, true);

  lay.detailLines.forEach((line, i) => {
    const x = lay.inner.x + Math.floor((lay.inner.w - displayWidth(line)) / 2);
    writeText(cells, b, x, lay.detailY + i, line, palette.colors.muted, veil, false);
  });

  // Special override button: warm-tinted call-to-action pill with crisp keycap + bold label.
  for (let col = lay.button.x; col < lay.button.x + lay.button.w; col++) {
    writeText(cells, b, col, lay.button.y, " ", btnFg, btnBg, true);
  }
  if (lay.compactButton) {
    writeText(cells, b, lay.button.x + 1, lay.button.y, lay.buttonLabel, btnFg, btnBg, true);
  } else {
    const keyEnd = writeText(cells, b, lay.button.x + 1, lay.button.y, ` ${lay.buttonKey} `, keyFg, keyBg, true);
    writeText(cells, b, keyEnd + 1, lay.button.y, lay.buttonLabel, btnFg, btnBg, true);
  }

  if (lay.note && lay.noteY !== null) {
    const x = lay.inner.x + Math.floor((lay.inner.w - displayWidth(lay.note)) / 2);
    writeText(
      cells,
      b,
      x,
      lay.noteY,
      lay.note,
      lay.noteIsError ? palette.colors.hot : palette.colors.faint,
      veil,
      lay.noteIsError,
    );
  }

  // Flush the composed grid with minimal SGR transitions and keep the cursor hidden.
  for (let row = 0; row < b.h; row++) {
    w.write(`\x1b[${b.y + row + 1};${b.x + 1}H`);
    let lastFg: palette.Rgb | null = null;
    let lastBg: palette.Rgb | null = null;
    let lastBold = false;
    let lastItalic = false;
    let lastUnderline = false;
    let lastStrike = false;
    let started = false;
    for (let col = 0; col < b.w; col++) {
      const cell = cells[row][col];
      if (cell.width === 0) continue;
      const attrsChanged =
        !started ||
        cell.bold !== lastBold ||
        cell.italic !== lastItalic ||
        cell.underline !== lastUnderline ||
        cell.strike !== lastStrike;
      if (attrsChanged) {
        const fields = ["0"];
        if (cell.bold) fields.push("1");
        if (cell.italic) fields.push("3");
        if (cell.underline) fields.push("4");
        if (cell.strike) fields.push("9");
        fields.push("38", "2", String(cell.fg[0]), String(cell.fg[1]), String(cell.fg[2]));
        fields.push("48", "2", String(cell.bg[0]), String(cell.bg[1]), String(cell.bg[2]));
        w.write(`\x1b[${fields.join(";")}m`);
        lastFg = cell.fg;
        lastBg = cell.bg;
        lastBold = cell.bold;
        lastItalic = cell.italic;
        lastUnderline = cell.underline;
        lastStrike = cell.strike;
        started = true;
      } else {
        if (!sameRgb(lastFg, cell.fg)) {
          w.write(palette.fgRgb(cell.fg));
          lastFg = cell.fg;
        }
        if (!sameRgb(lastBg, cell.bg)) {
          w.write(palette.bgRgb(cell.bg));
          lastBg = cell.bg;
        }
      }
      w.write(cell.ch);
    }
  }
  w.write("\x1b[0m\x1b[?25l");
}
