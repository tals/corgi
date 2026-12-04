import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fileAccess from "./file_access";
import * as filePeek from "./file_peek";
import { Rect } from "./layout";
import { Writer } from "./text";

const dirs: string[] = [];
const peeks: filePeek.Peek[] = [];
const indexes = mkdtempSync(join(tmpdir(), "corgi-lines-"));
beforeAll(() => {
  process.env.CORGI_LINE_INDEX_DIR = indexes;
});
afterAll(() => {
  delete process.env.CORGI_LINE_INDEX_DIR;
  rmSync(indexes, { recursive: true, force: true });
});
function file(name: string, text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "corgi-peek-"));
  dirs.push(dir);
  writeFileSync(join(dir, name), text);
  return join(dir, name);
}
async function peek(
  path: string,
  line: number | null = null,
  budget?: number,
  end_line: number | null = null,
): Promise<filePeek.Peek> {
  const p = new filePeek.Peek(path, { path, line, end_line, column: null }, () => {}, fileAccess.here, budget);
  peeks.push(p);
  await p.opened;
  return p;
}
const shown = (p: filePeek.Peek, rect: Rect) => {
  const w = new Writer();
  filePeek.draw(w, rect, p, null);
  return w.s.replace(/\x1b\[[\d;]*[A-Za-z]/g, "");
};
afterEach(() => {
  for (const p of peeks.splice(0)) p.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("sits diagonally off the pointer so neither anchor.x nor anchor.y is covered", () => {
  expect(filePeek.geometry(120, 40, { x: 30, y: 5 })).toEqual(new Rect(31, 6, 88, filePeek.rows + 3));
  expect(filePeek.geometry(120, 40, { x: 30, y: 30 })).toEqual(new Rect(31, 16, 88, filePeek.rows + 3));
  // Near the right edge: opens strictly to the left of anchor.x.
  const left = filePeek.geometry(60, 40, { x: 50, y: 5 })!;
  expect(left.x).toBe(0);
  expect(left.x + left.w).toBe(50);
  expect(filePeek.geometry(30, 40, { x: 0, y: 0 })).toBeNull();
});

test("expands symmetrically above and below until an edge, spilling the rest without moving visible lines", async () => {
  const lines = Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n");
  const path = file("a.ts", lines);
  const screenLines = (p: filePeek.Peek, rect: Rect): Map<number, number> => {
    const total = filePeek.bodyRows(rect),
      out = new Map<number, number>();
    for (let r = 0; r < total; r++) {
      const line = p.lineAt(r, total);
      if (line !== null) out.set(line, rect.y + 2 + r);
    }
    return out;
  };
  // Plenty of room on both sides: grows symmetrically (5 up, 6 down for 11 extra rows).
  const mid = await peek(path, 120);
  const mid_base = filePeek.geometry(120, 40, { x: 30, y: 10 })!;
  shown(mid, mid_base);
  const mid_before = screenLines(mid, mid_base);
  const mid_exp = filePeek.expand(mid, 120, 40, { x: 30, y: 10 })!;
  expect(mid.expansion).toEqual({ grow_up: 5, grow_down: 6 });
  expect(mid_exp.h).toBe(filePeek.expanded_rows + 3);
  expect(mid_exp.contains(30, mid_exp.y)).toBe(false);
  for (const [line, y] of mid_before) expect(screenLines(mid, mid_exp).get(line)).toBe(y);
  // Hitting the top edge early (base.y = 3): takes 3 up and spills the remaining 8 down.
  const top = await peek(path, 120);
  const top_base = filePeek.geometry(120, 40, { x: 30, y: 2 })!;
  shown(top, top_base);
  const top_before = screenLines(top, top_base);
  const top_exp = filePeek.expand(top, 120, 40, { x: 30, y: 2 })!;
  expect(top.expansion).toEqual({ grow_up: 3, grow_down: 8 });
  expect(top_exp.y).toBe(0);
  expect(top_exp.h).toBe(filePeek.expanded_rows + 3);
  for (const [line, y] of top_before) expect(screenLines(top, top_exp).get(line)).toBe(y);
  // Hitting the bottom edge early (base.y = 24, bottom = 38): takes 2 down and spills 9 up.
  const low = await peek(path, 120);
  const low_base = filePeek.geometry(120, 40, { x: 30, y: 23 })!;
  shown(low, low_base);
  const low_before = screenLines(low, low_base);
  const low_exp = filePeek.expand(low, 120, 40, { x: 30, y: 23 })!;
  expect(low.expansion).toEqual({ grow_up: 9, grow_down: 2 });
  expect(low_exp.y + low_exp.h).toBe(40);
  expect(low_exp.h).toBe(filePeek.expanded_rows + 3);
  const low_after = screenLines(low, low_exp);
  for (const [line, y] of low_before) expect(low_after.get(line)).toBe(y);
  // Collapsing back leaves every overlapping line at its exact screen row.
  filePeek.collapse(low, filePeek.bodyRows(low_base));
  const low_collapsed = screenLines(low, low_base);
  for (const [line, y] of low_collapsed) expect(low_after.get(line)).toBe(y);
  // A short file with no hidden lines does not expand into blank space.
  const tiny = await peek(file("tiny.ts", "a\nb\nc\n"), 2);
  const tiny_base = filePeek.geometry(120, 40, { x: 30, y: 5 })!;
  expect(filePeek.expand(tiny, 120, 40, { x: 30, y: 5 })!.h).toBe(tiny_base.h);
  // Near EOF (no lines below): spills all growth upward without shifting lines down.
  const eof = await peek(path, 198);
  const eof_base = filePeek.geometry(120, 40, { x: 30, y: 12 })!;
  shown(eof, eof_base);
  const eof_before = screenLines(eof, eof_base);
  const eof_exp = filePeek.expand(eof, 120, 40, { x: 30, y: 12 })!;
  expect(eof.expansion).toEqual({ grow_up: 11, grow_down: 0 });
  expect(eof_exp.h).toBe(filePeek.expanded_rows + 3);
  for (const [line, y] of eof_before) expect(screenLines(eof, eof_exp).get(line)).toBe(y);
});

test("materializes a moved title at its final row via braille dust while code rows append and brighten with the wave", async () => {
  const lines = Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n");
  const path = file("a.ts", lines);
  const p = await peek(path, 120);
  const anchor = { x: 30, y: 12 };
  const base = filePeek.geometry(120, 40, anchor)!;
  const base_rows = filePeek.bodyRows(base);
  shown(p, base);
  const screenLines = (rect: Rect) => {
    const total = filePeek.bodyRows(rect),
      out = new Map<number, number>();
    for (let r = 0; r < total; r++) {
      const line = p.lineAt(r, total);
      if (line !== null) out.set(line, rect.y + 2 + r);
    }
    return out;
  };
  const before = screenLines(base);
  const target = filePeek.expand(p, 120, 40, anchor, 1000)!;
  expect(p.expanded).toBe(true);
  // Immediately at its final rect (no creeping header); early in the wave, the title materializes via braille
  // while outer code rows append outward without braille noise.
  expect(target.h).toBe(filePeek.expanded_rows + 3);
  expect(filePeek.step(p, 1000 + Math.round(filePeek.expand_duration_ms * 0.2), base_rows)).toBe(true);
  expect(filePeek.geometry(120, 40, anchor, p.expansion)!).toEqual(target);
  const early = shown(p, target);
  expect(early).toMatch(/[\u2800-\u28ff]/);
  expect(early).toContain("120 const v120 = 120;");
  // Near newly revealed line (114) has already appended, while the furthest line (110) awaits the wave.
  expect(early).toContain("114 const v114 = 114;");
  expect(early).not.toContain("110 const v110 = 110;");
  for (const [line, y] of before) expect(screenLines(target).get(line)).toBe(y);
  // At completion, every row and the title are crisp with no braille remaining.
  expect(filePeek.step(p, 1000 + filePeek.expand_duration_ms, base_rows)).toBe(false);
  const full_text = shown(p, target);
  expect(full_text).not.toMatch(/[\u2800-\u28ff]/);
  expect(full_text).toContain("a.ts:120");
  expect(full_text).toContain("110 const v110 = 110;");
  for (const [line, y] of before) expect(screenLines(target).get(line)).toBe(y);
  // Collapsing crumbles the title, retracts outer rows inward, and settles cleanly back at base.
  filePeek.collapse(p, base_rows, 2000);
  expect(p.expanded).toBe(false);
  expect(filePeek.step(p, 2000 + Math.round(filePeek.expand_duration_ms * 0.45), base_rows)).toBe(true);
  expect(filePeek.geometry(120, 40, anchor, p.expansion)!).toEqual(target);
  expect(shown(p, target)).toMatch(/[\u2800-\u28ff]/);
  expect(filePeek.step(p, 2000 + filePeek.expand_duration_ms, base_rows)).toBe(false);
  expect(p.expansion).toBeNull();
  for (const [line, y] of before) expect(screenLines(base).get(line)).toBe(y);
});

test("expanding inside a long indented block keeps pinned lines at their screen rows", async () => {
  const lines = [
    "export class Demo {",
    "  run() {",
    ...Array.from({ length: 80 }, (_, i) => `    const v${i + 1} = ${i + 1};`),
    "  }",
    "}",
  ].join("\n");
  const p = await peek(file("demo.ts", lines), 40);
  const anchor = { x: 20, y: 12 };
  const base = filePeek.geometry(120, 44, anchor)!;
  const base_rows = filePeek.bodyRows(base);
  p.reader!.sync(base_rows);
  expect(p.reader!.pinned(base_rows, true)).toEqual([0, 1]);
  const screenLines = (rect: Rect) => {
    const out = new Map<number, number>();
    const total = filePeek.bodyRows(rect);
    for (let r = 0; r < total; r++) {
      const line = p.lineAt(r, total);
      if (line !== null) out.set(line, rect.y + 2 + r);
    }
    return out;
  };
  const before = screenLines(base);
  expect(before.get(1)).toBe(base.y + 2);
  expect(before.get(2)).toBe(base.y + 3);
  const expanded = filePeek.expand(p, 120, 44, anchor)!;
  expect(p.expansion!.grow_up).toBe(0);
  expect(p.expansion!.grow_down).toBe(filePeek.expanded_rows - base_rows);
  expect(filePeek.bodyRows(expanded)).toBe(filePeek.expanded_rows);
  const after = screenLines(expanded);
  for (const [line, y] of before) expect(after.get(line)).toBe(y);
  filePeek.collapse(p, base_rows);
  const collapsed = screenLines(base);
  for (const [line, y] of before) expect(collapsed.get(line)).toBe(y);
});

test("renders and hit-tests all body rows when expanded", async () => {
  const lines = Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n");
  const p = await peek(file("a.ts", lines), 120);
  const base = new Rect(0, 0, 80, filePeek.rows + 3);
  const expanded = new Rect(0, 0, 80, filePeek.expanded_rows + 3);
  expect(shown(p, base)).toContain("120 const v120 = 120;");
  const text = shown(p, expanded);
  expect(text).toContain("115 const v115 = 115;");
  expect(text).toContain("136 const v136 = 136;");
  const row18 = filePeek.bodyRow(expanded, 10, 2 + 18)!;
  expect(row18).toBe(18);
  expect(p.lineAt(row18, filePeek.bodyRows(expanded))).toBe(133);
  filePeek.wheel(p, false, filePeek.bodyRows(expanded));
  expect(p.lineAt(0, filePeek.bodyRows(expanded))).toBe(118);
});

test("shows the named line amid its context, and the line under a click", async () => {
  const lines = Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n");
  const p = await peek(file("a.ts", lines), 120);
  const rect = new Rect(0, 0, 80, filePeek.rows + 3);
  const text = shown(p, rect);
  expect(text).toContain("a.ts:120");
  expect(text).toContain("200 lines");
  expect(text).toContain("120 const v120 = 120;");
  expect(text).toContain("115 const v115");
  expect(text).toContain("125 const v125");
  expect(p.lineAt(filePeek.bodyRow(rect, 10, 2 + 5)!)).toBe(120);
  filePeek.wheel(p, false);
  expect(p.lineAt(0)).toBe(118);
});

test("shows a named line range in the header and centers it", async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n");
  const path = file("account.ts", lines);
  const p = await peek(path, 313, undefined, 316);
  const rect = new Rect(0, 0, 80, filePeek.rows + 3);
  const text = shown(p, rect);
  expect(text).toContain("account.ts:313-316");
  expect(text).toContain("313 const v313 = 313;");
  expect(text).toContain("316 const v316 = 316;");
  expect(p.lineAt(3)).toBe(313);
  expect(p.lineAt(6)).toBe(316);
  // Different end lines do not reuse the same peek.
  const store = new filePeek.Peeks(() => {});
  try {
    const a = store.get(path, { path, line: 313, end_line: 316, column: null });
    const b = store.get(path, { path, line: 313, end_line: 320, column: null });
    expect(b).not.toBe(a);
    await b.opened;
  } finally {
    store.clear();
  }
});

test("follows a log's end, and pauses once scrolled up", async () => {
  const path = file("x.log", Array.from({ length: 40 }, (_, i) => `INFO step ${i}`).join("\n") + "\n");
  const p = await peek(path);
  const rect = new Rect(0, 0, 80, filePeek.rows + 3);
  expect(shown(p, rect)).toContain("● live");
  expect(shown(p, rect)).toContain("step 39");
  filePeek.wheel(p, true);
  appendFileSync(path, "WARN step 40\n");
  await p.reader!.source.refresh();
  const text = shown(p, rect);
  expect(text).toContain("‖ paused");
  expect(text).toContain("1 new");
});

test("a line deep in a large log is asked about, found once asked, with the scan's progress between", async () => {
  const lines = Array.from({ length: 300_000 }, (_, i) => `INFO step ${i + 1}`).join("\n") + "\n";
  const path = file("deep.log", lines),
    rect = new Rect(0, 0, 80, filePeek.rows + 3);
  // Not a byte scanned on the pointer's say-so: the card asks, over the log's end.
  const p = await peek(path, 250_000, 0);
  let text = shown(p, rect);
  expect(text).toContain("Finding line 250,000 may take a while");
  expect(text).toContain("▸ Find line 250,000");
  expect(text).toContain("step 300000");
  expect(p.hit(1)).toEqual({ kind: "find" });
  expect(p.hit(0)).toBeNull();
  expect(p.hit(filePeek.banner_rows + 2)?.kind).toBe("line");
  expect(p.banner).toBe(filePeek.banner_rows);
  // The row starts the scan, whose progress shows while it runs.
  const s = p.reader!.source,
    seen: string[] = [];
  const find = Reflect.get(s, "fh").find.bind(Reflect.get(s, "fh"));
  Reflect.get(s, "fh").find = (n: number, opts: { progress?: (x: unknown) => void }) =>
    find(n, {
      ...opts,
      progress: (x: { scanned: number; size: number; lines: number }) => {
        opts.progress?.(x);
        seen.push(shown(p, rect));
      },
    });
  p.find();
  for (let i = 0; i < 100 && s.seeks === 0; i++) await Bun.sleep(10);
  expect(s.far).toBeNull();
  expect(seen.some(t => /Finding line 250,000… [\d.]+ [KM]B of [\d.]+ MB · [\d,]+ lines/.test(t))).toBe(true);
  text = shown(p, rect);
  expect(text).not.toContain("Find line");
  expect(text).toContain("250000 INFO step 250000");
  expect(p.lineAt(5)).toBe(250_000);
  expect(p.banner).toBe(0);
  // Found and indexed, the same line opens without asking next time.
  const again = await peek(path, 250_000, 0);
  expect(again.banner).toBe(0);
  expect(shown(again, rect)).toContain("250000 INFO step 250000");
});

test("says when it can't read the file", async () => {
  const p = await peek("/nonexistent/corgi/file.ts");
  expect(shown(p, new Rect(0, 0, 60, filePeek.rows + 3))).toContain("Can't read it: ENOENT");
});
