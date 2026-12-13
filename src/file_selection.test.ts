import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Canvas } from "./canvas";
import { double_click_ms } from "./clock";
import * as fileSelection from "./file_selection";
import { Source } from "./file_source";
import { Reader } from "./file_view";
import * as palette from "./palette";

const dirs: string[] = [];
const opened: Source[] = [];
afterEach(async () => {
  for (const source of opened.splice(0)) await source.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function openReader(name: string, text: string, line: number | null = null): Promise<Reader> {
  const dir = mkdtempSync(join(tmpdir(), "corgi-sel-"));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, text);
  const source = await Source.open(path, { follow: false, line });
  opened.push(source);
  return new Reader(source, line);
}

const vp = (reader: Reader, rows = 12, cols = 40, shift = 0): fileSelection.Viewport => {
  const code = reader.source.mode === "code";
  return { reader, rows, cols, code, shift, text_col: reader.textColumn(code) };
};

test("extractLine handles tabs, wide characters, combining marks, CRLF and full-line spans", () => {
  expect(fileSelection.extractLine("\tconst x = 1;\r", 0, Infinity)).toBe("\tconst x = 1;");
  expect(fileSelection.extractLine("\tconst x = 1;", 0, 3)).toBe("\t");
  expect(fileSelection.extractLine("\tconst x = 1;", 2, 8)).toBe("  const");
  expect(fileSelection.extractLine("\tconst x = 1;", 4, 8)).toBe("const");
  // Wide CJK glyph covers display columns 1..2; touching either half includes the whole glyph.
  expect(fileSelection.extractLine("a界bc", 1, 1)).toBe("界");
  expect(fileSelection.extractLine("a界bc", 2, 3)).toBe("界b");
  // Combining mark follows its base character.
  expect(fileSelection.extractLine("cafe\u0301!", 0, 3)).toBe("cafe\u0301");
});

test("wordBounds separates identifiers, spaces, operators and individual brackets", () => {
  const line = "  view.reader === fn(a_1, b2)";
  expect(fileSelection.wordBounds(line, 0)).toEqual({ start: 0, end: 1 });
  expect(fileSelection.wordBounds(line, 3)).toEqual({ start: 2, end: 5 });
  expect(fileSelection.wordBounds(line, 6)).toEqual({ start: 6, end: 6 });
  expect(fileSelection.wordBounds(line, 9)).toEqual({ start: 7, end: 12 });
  expect(fileSelection.wordBounds(line, 15)).toEqual({ start: 14, end: 16 });
  expect(fileSelection.wordBounds(line, 20)).toEqual({ start: 20, end: 20 });
  expect(fileSelection.wordBounds(line, 22)).toEqual({ start: 21, end: 23 });
  expect(fileSelection.wordBounds(line, 100)).toBeNull();
});

test("drag to bottom and top edges autoscrolls with Ghostty policy (1 row per 15ms) to select past screen height", async () => {
  const lines = Array.from({ length: 120 }, (_, i) => `line-${String(i + 1).padStart(3, "0")} ${"x".repeat(60)}`);
  const reader = await openReader("many.ts", lines.join("\n"), 1);
  reader.sync(10);
  const g = new fileSelection.Gesture();
  const view = vp(reader, 12, 40); // 10 body rows (y = 1..10), footer at y = 11
  const tx = view.text_col;

  // Start drag on line 3 (y = 3), col 5 ("003 ...").
  expect(g.press(view, tx + 5, 3, 1000)).toBe(true);
  // Dragging onto last body row (y = 10) selects without autoscrolling.
  g.drag(view, tx + 7, 10, 1005);
  expect(g.autoscroll).toBe("none");
  expect(g.autoscrollDue(view)).toBe(Infinity);

  // Dragging onto footer (y = 11, bottom edge) immediately arms 15ms autoscroll down.
  g.drag(view, tx + 7, 11, 1010);
  expect(g.autoscroll).toBe("down");
  expect(g.autoscrollDue(view)).toBe(1010 + fileSelection.autoscroll_ms);

  // Horizontal movement along bottom edge keeps the scheduled tick without resetting it.
  g.drag(view, tx + 9, 11, 1020);
  expect(g.autoscrollDue(view)).toBe(1010 + fileSelection.autoscroll_ms);
  expect(g.tick(view, 1024)).toBe(false);

  // Tick 30 times (30 rows down, well beyond the 10-row viewport!).
  let now = 1025;
  for (let i = 0; i < 30; i++) {
    expect(g.tick(view, now)).toBe(true);
    now += fileSelection.autoscroll_ms;
  }
  expect(reader.top).toBe(30);

  // Moving back inside the body immediately stops autoscroll.
  g.drag(view, tx + 7, 10, now);
  expect(g.autoscroll).toBe("none");
  expect(g.autoscrollDue(view)).toBe(Infinity);

  // Release copies lines 3 through 40 with full untruncated middle lines (no `›` truncation!).
  const copied = g.release(view)!;
  const parts = copied.split("\n");
  expect(parts).toHaveLength(38);
  expect(parts[0]).toBe(lines[2].slice(5));
  expect(parts[1]).toBe(lines[3]);
  expect(parts[36]).toBe(lines[38]);
  expect(parts[37]).toBe("line-040");

  // Now drag UP to top edge (y = 0, header) from line 35 and scroll back up 20 rows.
  expect(g.press(view, tx + 7, 5, now + 500)).toBe(true);
  g.drag(view, tx + 2, 0, now + 505);
  expect(g.autoscroll).toBe("up");
  let t = now + 505 + fileSelection.autoscroll_ms;
  for (let i = 0; i < 20; i++) {
    expect(g.tick(view, t)).toBe(true);
    t += fileSelection.autoscroll_ms;
  }
  expect(reader.top).toBe(10);
  const up_copied = g.release(view)!;
  const up_parts = up_copied.split("\n");
  expect(up_parts[0]).toBe(lines[10].slice(2));
  expect(up_parts[up_parts.length - 1]).toBe("line-035");
});

test("dragging up onto sticky pinned context headers triggers autoscroll up and uncovers hidden lines", async () => {
  const code = [
    "export class Outer {",
    "  method() {",
    ...Array.from({ length: 40 }, (_, i) => `    step(${i + 1});`),
    "  }",
    "}",
  ].join("\n");
  const reader = await openReader("sticky.ts", code, 25);
  reader.sync(10);
  const view = vp(reader, 12, 40);
  const tx = view.text_col;
  // Two pinned context rows cover body rows 0 and 1 (pane y = 1, 2).
  expect(fileSelection.firstScrollableRow(reader, 10, true)).toBe(2);
  const start_top = reader.top;
  const g = new fileSelection.Gesture();
  expect(g.press(view, tx + 6, 5, 100)).toBe(true);
  // Drag onto y = 2 (the lower sticky header): autoscroll UP activates immediately.
  g.drag(view, tx + 4, 2, 110);
  expect(g.autoscroll).toBe("up");
  expect(g.tick(view, 125)).toBe(true);
  expect(reader.top).toBe(start_top - 1);
  // Moving back down to y = 3 (first scrollable row) stops autoscroll.
  g.drag(view, tx + 4, 3, 130);
  expect(g.autoscroll).toBe("none");
});

test("double-click word and triple-click line gestures extend across drags and edge autoscroll", async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `const item_${i + 1} = value_${i + 1};`);
  const reader = await openReader("words.ts", lines.join("\n"), 1);
  reader.sync(8);
  const view = vp(reader, 10, 50);
  const tx = view.text_col;
  const g = new fileSelection.Gesture();

  // Single click copies nothing.
  expect(g.press(view, tx + 8, 2, 100)).toBe(true);
  expect(g.release(view)).toBeNull();
  // Second click within double_click_ms selects whole word "item_2".
  expect(g.press(view, tx + 8, 2, 100 + double_click_ms - 50)).toBe(true);
  expect(g.release(view)).toBe("item_2");
  // Third click within double_click_ms selects entire line 2.
  expect(g.press(view, tx + 8, 2, 100 + double_click_ms)).toBe(true);
  expect(g.release(view)).toBe("const item_2 = value_2;");

  // Double-click and drag down to bottom edge autoscrolls by whole words.
  const t0 = 2000;
  expect(g.press(view, tx + 8, 3, t0)).toBe(true);
  expect(g.release(view)).toBeNull();
  expect(g.press(view, tx + 8, 3, t0 + 100)).toBe(true);
  g.drag(view, tx + 17, 9, t0 + 120); // footer y = 9 -> autoscroll down
  expect(g.autoscroll).toBe("down");
  expect(g.tick(view, t0 + 135)).toBe(true);
  expect(g.tick(view, t0 + 150)).toBe(true);
  const text = g.release(view)!;
  expect(text.startsWith("item_3 = value_3;\n")).toBe(true);
  expect(text.endsWith("value_10")).toBe(true);

  // Because the previous press dragged, an immediate press at the same spot starts fresh (no double-click).
  expect(g.press(view, tx + 8, 3, t0 + 160)).toBe(true);
  expect(g.release(view)).toBeNull();
});

test("tail log selections stay anchored across prepended blocks and keep following paused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-sel-tail-"));
  dirs.push(dir);
  const path = join(dir, "app.log");
  writeFileSync(
    path,
    Array.from({ length: 8000 }, (_, i) => `2026-11-08 INFO entry-${i + 1} payload`).join("\n") + "\n",
  );
  const source = await Source.open(path, { follow: false });
  opened.push(source);
  const reader = new Reader(source);
  reader.sync(10);
  expect(reader.following).toBe(true);
  const view = vp(reader, 12, 60);
  const tx = view.text_col;
  const g = new fileSelection.Gesture();

  // Press near the bottom and drag down to footer: pauses following and stays paused at end.
  expect(g.press(view, tx + 16, 8, 100)).toBe(true);
  g.drag(view, tx + 30, 11, 110);
  expect(reader.following).toBe(false);
  g.tick(view, 125);
  expect(reader.following).toBe(false);
  const end_copy = g.release(view)!;
  expect(end_copy).toContain("entry-8000");

  // Anchor near top of loaded window, load earlier block, and verify anchor shifts accurately!
  reader.top = 2;
  reader.sync(10);
  const anchored_line = source.line(reader.top + 1);
  expect(g.press(view, tx, 2, 500, "line")).toBe(true);
  const before_prepended = source.prepended;
  await source.earlier();
  expect(source.prepended).toBeGreaterThan(before_prepended);
  reader.sync(10);
  expect(g.release(view)).toBe(anchored_line);
});

test("paint highlights only visible selectable text cells, respecting horizontal shift and skipping pins and scrollbar", async () => {
  const code = [
    "function outer() {",
    ...Array.from({ length: 20 }, (_, i) => `  const line_${i + 1} = "hello world";`),
    "}",
  ].join("\n");
  const reader = await openReader("paint.ts", code, 10);
  reader.sync(8);
  const view = vp(reader, 10, 30, 2); // shifted 2 columns right
  const tx = view.text_col;
  const g = new fileSelection.Gesture();

  // Select across lines 9..11 in line mode.
  const r_first = reader.at(2, 8, true)!;
  expect(g.press(view, tx, 3, 100, "line")).toBe(true);
  g.drag(view, tx, 5, 110);
  const c = new Canvas(0, 0, 30, 10);
  reader.draw(c, 0, 1, 30, 8, { bg: null, context: true, folds: true, scrollbar: true, shift: 2 });
  g.paint(c, view);

  // Pinned row (y = 1) is never highlighted.
  expect(c.cells[1][tx].bg).not.toEqual(palette.selection_bg);
  // Gutter and scrollbar on selected row y = 3 are never highlighted.
  expect(c.cells[3][0].bg).not.toEqual(palette.selection_bg);
  expect(c.cells[3][tx - 1].bg).not.toEqual(palette.selection_bg);
  expect(c.cells[3][29].bg).not.toEqual(palette.selection_bg);
  // Selected text area IS highlighted.
  expect(c.cells[3][tx].bg).toEqual(palette.selection_bg);
  expect(c.cells[4][tx].bg).toEqual(palette.selection_bg);
  expect(c.cells[5][tx].bg).toEqual(palette.selection_bg);
  // Selection text copies full original line (including the 2 shifted-off leading spaces!).
  expect(g.release(view)!.split("\n")[0]).toBe(reader.source.line(r_first.row));
});
