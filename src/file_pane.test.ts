import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Canvas } from "./canvas";
import * as fileAccess from "./file_access";
import * as filePane from "./file_pane";
import { Source } from "./file_source";
import { Reader } from "./file_view";
import * as i18n from "./i18n";
import * as palette from "./palette";
import * as terminalInput from "./terminal_input";
import { displayWidth, Writer } from "./text";

const dirs: string[] = [];
const opened: Source[] = [];
afterEach(async () => {
  for (const source of opened.splice(0)) await source.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("takes a path and the line, end line and column to open at", () => {
  expect(filePane.parseArgs(["/a/b.ts"])).toEqual({ path: "/a/b.ts", line: null, end_line: null, column: null });
  expect(filePane.parseArgs(["/a/b.ts", "--line", "12", "--end-line", "18", "--column", "3"])).toEqual({
    path: "/a/b.ts",
    line: 12,
    end_line: 18,
    column: 3,
  });
  // An end line not past --line, or without --line, is ignored.
  expect(filePane.parseArgs(["/a/b.ts", "--line", "12", "--end-line", "12"])).toEqual({
    path: "/a/b.ts",
    line: 12,
    end_line: null,
    column: null,
  });
  expect(filePane.parseArgs(["/a/b.ts", "--end-line", "18"])).toEqual({
    path: "/a/b.ts",
    line: null,
    end_line: null,
    column: null,
  });
  expect(filePane.parseArgs([])).toBeNull();
  expect(filePane.parseArgs(["/a", "--line", "0"])).toBeNull();
  expect(filePane.parseArgs(["/a", "--end-line", "0"])).toBeNull();
  expect(filePane.parseArgs(["/a", "/b"])).toBeNull();
});

test("opens editors at the line as each expects, through the shell as git runs them", async () => {
  const run = (editor: string, line: number | null) => filePane.editorCommand(editor, "/a.ts", line).slice(4);
  expect(run("nvim", 12)).toEqual(["+12", "/a.ts"]);
  expect(run("emacs -nw", 12)).toEqual(["+12", "/a.ts"]);
  expect(run("/usr/bin/code --wait", 12)).toEqual(["-g", "/a.ts:12"]);
  expect(run('"/Applications/Visual Studio Code.app/bin/code" --wait', 12)).toEqual(["-g", "/a.ts:12"]);
  expect(run("hx", 12)).toEqual(["/a.ts:12"]);
  expect(filePane.editorCommand("", "/a.ts", null)).toEqual(["/bin/sh", "-c", 'vi "$@"', "vi", "/a.ts"]);
  // A quoted path in the setting stays one argument.
  const argv = filePane.editorCommand(`printf '%s\\n' -u "/tmp/My Config/init.vim"`, "/a.ts", 12);
  const out = await new Response(Bun.spawn(argv, { stdout: "pipe" }).stdout).text();
  expect(out.split("\n")).toEqual(["-u", "/tmp/My Config/init.vim", "+12", "/a.ts", ""]);
});

test("reads keys and mouse reports from terminal input, waiting out a key a read cut short", () => {
  const parser = new terminalInput.Parser(),
    read = (data: string, now: number) => filePane.input(parser.feed(Buffer.from(data, "latin1"), now));
  expect(read("jk\x1b[B\x1b[6~G", 0)).toEqual([
    { key: "down" },
    { key: "up" },
    { key: "down" },
    { key: "page_down" },
    { key: "end" },
  ]);
  expect(read("\x1b[<64;5;7M\x1b[<0;1;3m", 0)).toEqual([
    { mouse: { button: 64, x: 4, y: 6, release: false } },
    { mouse: { button: 0, x: 0, y: 2, release: true } },
  ]);
  // An arrow split between reads moves rather than closing the pane.
  expect(read("\x1b", 1)).toEqual([]);
  expect(read("[", 2)).toEqual([]);
  expect(read("A", 3)).toEqual([{ key: "up" }]);
  // Escape alone closes it once nothing follows.
  expect(read("\x1b", 10)).toEqual([]);
  expect(filePane.input(parser.expire(10 + 49))).toEqual([]);
  expect(filePane.input(parser.expire(parser.due()))).toEqual([{ key: "quit" }]);
});

test("draws a header, the file and its keys, and folds from the gutter", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-pane-"));
  dirs.push(dir);
  const path = join(dir, "a.ts");
  writeFileSync(path, "function f() {\n  one();\n  two();\n}\nf();\n");
  const source = await Source.open(path, { follow: false });
  opened.push(source);
  const view = new filePane.View(new Reader(source, 2), 2);
  const plain = (s: string) => s.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  const frame = plain(view.draw(60, 8));
  expect(frame).toContain("a.ts");
  expect(frame).toContain("5 lines");
  expect(frame).toContain("one();");
  expect(frame).toContain("q close");
  view.mouse(0, 0, 1, false, 8);
  expect(view.reader.folded).toEqual(new Set([0]));
  expect(plain(view.draw(60, 8))).toContain("⋯ 3 lines");
  expect(view.lineShown(8)).toBe(2);
});

test("the editor opens at the named line while it shows, and at the top line once scrolled away", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-pane-"));
  dirs.push(dir);
  const path = join(dir, "a.txt");
  writeFileSync(path, Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n"));
  const source = await Source.open(path, { follow: false });
  opened.push(source);
  const view = new filePane.View(new Reader(source, 50), 50);
  view.draw(60, 12);
  expect(view.lineShown(12)).toBe(50);
  view.key("page_down", 12);
  view.key("page_down", 12);
  view.draw(60, 12);
  expect(view.lineShown(12)).toBe(view.reader.top + 1);
  expect(view.lineShown(12)).not.toBe(50);
});

test("frames what a viewer asks a pane's process, whole or in pieces, among keys", () => {
  const edit = filePane.editRequest(42);
  expect(filePane.requests(edit)).toEqual({ found: [{ edit: 42 }], other: "", rest: "" });
  expect(
    filePane.requests("j" + filePane.quiet_request + "k" + filePane.editRequest(null) + filePane.quit_request),
  ).toEqual({ found: ["quiet", { edit: null }, "quit"], other: "jk", rest: "" });
  // Keys pass, an arrow's Escape too; a lone Escape waits to see what follows.
  expect(filePane.requests("j\x1b[Bq")).toEqual({ found: [], other: "j\x1b[Bq", rest: "" });
  expect(filePane.requests("j\x1b")).toEqual({ found: [], other: "j", rest: "\x1b" });
  // A read can end at any byte, the first Escape too.
  for (let cut = 1; cut < edit.length; cut++) {
    const first = filePane.requests("j" + edit.slice(0, cut));
    expect(first.found).toEqual([]);
    expect(first.other).toBe("j");
    expect(filePane.requests(first.rest + edit.slice(cut))).toEqual({ found: [{ edit: 42 }], other: "", rest: "" });
  }
  const target = { path: "/tmp/my dir/app.ts", line: 10, end_line: 15, column: 2 };
  const open = filePane.openRequest(target);
  expect(filePane.requests(open)).toEqual({ found: [{ open: target }], other: "", rest: "" });
  for (const cut of [1, 10, Math.floor(open.length / 2), open.length - 1]) {
    const first = filePane.requests("k" + open.slice(0, cut));
    expect(first.found).toEqual([]);
    expect(first.other).toBe("k");
    expect(filePane.requests(first.rest + open.slice(cut))).toEqual({
      found: [{ open: target }],
      other: "",
      rest: "",
    });
  }
});

test("a viewer reads a pane's file itself and keeps its keys from the pane's process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-"));
  dirs.push(dir);
  const path = join(dir, "app.ts");
  writeFileSync(path, Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  let woke!: () => void;
  const ready = new Promise<void>(resolve => (woke = resolve));
  const panes = new filePane.Panes(() => woke());
  const named = { path, line: 100, end_line: null, column: null };
  const told: number[] = [];
  panes.sync([{ id: 3, view: named }], fileAccess.here, id => told.push(id));
  const hosted = panes.get(3)!;
  // The same name keeps what's open, and its process is told once.
  panes.sync([{ id: 3, view: { ...named } }], fileAccess.here, id => told.push(id));
  expect(panes.get(3)).toBe(hosted);
  expect(told).toEqual([3]);
  await ready;
  opened.push(hosted.view!.reader.source);
  const text = () => {
    const w = new Writer();
    hosted.draw(w, 10, 5, 60, 20, null);
    return w.s.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  };
  expect(text()).toContain("const v100 = 100;");
  const top = hosted.view!.reader.top;
  expect(hosted.key("j", 20)).toBe("");
  expect(hosted.view!.reader.top).toBe(top + 1);
  hosted.mouse(65, 4, 4, false, 20);
  expect(hosted.view!.reader.top).toBe(top + 4);
  // A drag selects the text it crosses, without the line numbers, and copies it on release.
  text();
  const col = hosted.view!.textColumn,
    first = hosted.view!.reader.source.number(hosted.view!.reader.at(2, 18, true)!.row)!;
  expect(hosted.mouse(0, col + 6, 3, false, 20)).toBeNull();
  expect(hosted.mouse(32, col + 8, 4, false, 20)).toBeNull();
  expect(hosted.mouse(0, col + 8, 4, true, 20)).toBe(`v${first} = ${first};\nconst v${first + 1}`);
  // A click alone copies nothing, and Shift changes nothing.
  expect(hosted.mouse(4, col + 6, 3, false, 20)).toBeNull();
  expect(hosted.mouse(4, col + 6, 3, true, 20)).toBeNull();
  // A paste isn't keys. The editor and the end are the process's to do.
  expect(hosted.key("qqq", 20)).toBe("");
  expect(hosted.key("e", 20)).toBe(filePane.editRequest(hosted.view!.lineShown(20)));
  expect(hosted.key("q", 20)).toBe(filePane.quit_request);
  // A pane that names no file lets go of it.
  panes.sync([{ id: 3, view: null }], fileAccess.here);
  expect(panes.get(3)).toBeNull();
});

test("hosted viewer highlights every line of a range and holds optimistic switches until confirmed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-range-"));
  dirs.push(dir);
  const path = join(dir, "app.ts"),
    other = join(dir, "other.ts");
  writeFileSync(path, Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  writeFileSync(other, Array.from({ length: 80 }, (_, i) => `const o${i + 1} = ${i + 1};`).join("\n"));
  let woke = () => {};
  const panes = new filePane.Panes(() => woke());
  const first = { path, line: 100, end_line: 103, column: null };
  let ready = new Promise<void>(resolve => (woke = resolve));
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 1000);
  await ready;
  const hosted = panes.get(3)!;
  opened.push(hosted.view!.reader.source);
  const c = new Canvas(0, 0, 60, 20);
  hosted.view!.paint(c, 60, 20);
  const highlighted = [];
  for (let y = 1; y < 19; y++) {
    const row = c.cells[y]
      .slice(0, -1)
      .map(cell => cell.ch)
      .join("");
    if (c.cells[y][10].bg === palette.colors.selected) highlighted.push(row.trim());
  }
  expect(highlighted).toEqual([
    "100 const v100 = 100;",
    "101 const v101 = 101;",
    "102 const v102 = 102;",
    "103 const v103 = 103;",
  ]);
  // Switching optimistically holds the new file across stale snapshots until the daemon catches up.
  const second = { path: other, line: 20, end_line: 22, column: null };
  ready = new Promise<void>(resolve => (woke = resolve));
  panes.open(3, second, fileAccess.here, 1000);
  const switched = panes.get(3)!;
  expect(switched).not.toBe(hosted);
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 1500);
  expect(panes.get(3)).toBe(switched);
  panes.sync([{ id: 3, view: second }], fileAccess.here, undefined, 1600);
  expect(panes.get(3)).toBe(switched);
  await ready;
  opened.push(switched.view!.reader.source);
  // Once confirmed, a later daemon change updates normally.
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 1700);
  expect(panes.get(3)).not.toBe(switched);
  // A remote latency baseline extends the optimistic hold past 2000 ms.
  const failures: string[] = [];
  ready = new Promise<void>(resolve => (woke = resolve));
  panes.open(3, second, fileAccess.here, 2000, reason => failures.push(reason), 800);
  const remote_switched = panes.get(3)!;
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 4500);
  expect(panes.get(3)).toBe(remote_switched);
  expect(failures).toEqual([]);
  await ready;
  opened.push(remote_switched.view!.reader.source);
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 4800);
  expect(panes.get(3)).not.toBe(remote_switched);
  expect(failures).toHaveLength(1);
  panes.clear();
});

test("failed optimistic switches report the error and restore the previous file immediately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-fail-"));
  dirs.push(dir);
  const path = join(dir, "app.ts"),
    missing = join(dir, "missing.ts");
  writeFileSync(path, "const ok = 1;\n");
  let woke = () => {};
  const panes = new filePane.Panes(() => woke());
  const first = { path, line: 1, end_line: null, column: null };
  let ready = new Promise<void>(resolve => (woke = resolve));
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 1000);
  await ready;
  const original = panes.get(3)!;
  opened.push(original.view!.reader.source);
  // Standalone View displays a transient switch error and clears it on input.
  original.view!.error = "ENOENT";
  expect(original.view!.draw(60, 10)).toContain("Can't read it: ENOENT");
  original.view!.key("down", 10);
  expect(original.view!.error).toBeNull();
  // An optimistic switch to a missing file cancels the pending hold and reports the error.
  const failures: string[] = [];
  ready = new Promise<void>(resolve => (woke = resolve));
  panes.open(3, { path: missing, line: 1, end_line: null, column: null }, fileAccess.here, 1000, reason =>
    failures.push(reason),
  );
  await ready;
  expect(failures).toHaveLength(1);
  expect(failures[0]).toContain("ENOENT");
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 1100);
  expect(panes.get(3)!.file).toEqual(first);
  // A pending switch whose pane process never confirms also reports failure on expiry.
  const other = join(dir, "other.ts");
  writeFileSync(other, "const two = 2;\n");
  const timeouts: string[] = [];
  panes.open(3, { path: other, line: 1, end_line: null, column: null }, fileAccess.here, 2000, reason =>
    timeouts.push(reason),
  );
  panes.sync([{ id: 3, view: first }], fileAccess.here, undefined, 5000);
  expect(timeouts).toEqual(["ReadFailed"]);
  expect(panes.get(3)!.file).toEqual(first);
  panes.clear();
});

test("interactive scrollbar drags and track-clicks without selecting text, and exposes pointer shapes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-sb-"));
  dirs.push(dir);
  const path = join(dir, "long.ts");
  writeFileSync(path, Array.from({ length: 300 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  let woke = () => {};
  const panes = new filePane.Panes(() => woke());
  const ready = new Promise<void>(resolve => (woke = resolve));
  panes.sync([{ id: 1, view: { path, line: 1, end_line: null, column: null } }], fileAccess.here);
  await ready;
  const hosted = panes.get(1)!;
  opened.push(hosted.view!.reader.source);
  const cols = 60,
    rows = 20;
  const draw = (hy: number | null = null, hx: number | null = null) => {
    const w = new Writer();
    hosted.draw(w, 0, 0, cols, rows, hy, false, hx);
    return w.s.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  };
  draw();
  expect(hosted.view!.reader.top).toBe(0);
  // Pointer shapes distinguish text, line numbers, scrollbar thumb and track.
  expect(hosted.pointerShape(hosted.view!.textColumn + 2, 3, cols, rows)).toBe("text");
  expect(hosted.pointerShape(3, 3, cols, rows)).toBe("pointer");
  expect(hosted.pointerShape(cols - 1, 1, cols, rows)).toBe("grab");
  expect(hosted.pointerShape(cols - 1, 15, cols, rows)).toBe("pointer");

  // Grab the scrollbar thumb at row 1, drag to row 10, release: scrolls smoothly and copies nothing.
  expect(hosted.mouse(0, cols - 1, 1, false, rows, cols, 100)).toBeNull();
  expect(hosted.pointerShape(cols - 1, 1, cols, rows)).toBe("grabbing");
  expect(hosted.mouse(32, cols - 10, 10, false, rows, cols, 110)).toBeNull();
  const dragged_top = hosted.view!.reader.top;
  expect(dragged_top).toBeGreaterThan(100);
  expect(hosted.mouse(0, cols - 10, 10, true, rows, cols, 120)).toBeNull();
  expect(hosted.dragging).toBe(false);

  // Clicking the track near the bottom jumps directly near the end.
  expect(hosted.mouse(0, cols - 1, 18, false, rows, cols, 200)).toBeNull();
  expect(hosted.view!.reader.top).toBeGreaterThan(dragged_top);
  expect(hosted.mouse(0, cols - 1, 18, true, rows, cols, 210)).toBeNull();
  panes.clear();
});

test("line-number gutter drags, pinned header clicks, fold pills, horizontal wheel, footer actions and selection keys work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-ux-"));
  dirs.push(dir);
  const path = join(dir, "code.ts");
  const lines = [
    "export class Widget {",
    "  run() {",
    ...Array.from({ length: 40 }, (_, i) => `    const step_${i + 1} = "${"abcdefghij".repeat(6)}";`),
    "  }",
    "}",
  ];
  writeFileSync(path, lines.join("\n"));
  let woke = () => {};
  const panes = new filePane.Panes(() => woke());
  const ready = new Promise<void>(resolve => (woke = resolve));
  panes.sync([{ id: 2, view: { path, line: 25, end_line: null, column: null } }], fileAccess.here);
  await ready;
  const hosted = panes.get(2)!;
  opened.push(hosted.view!.reader.source);
  const cols = 60,
    rows = 16;
  const render = (hy: number | null = null, hx: number | null = null) => {
    const w = new Writer();
    hosted.draw(w, 0, 0, cols, rows, hy, false, hx);
    return w.s.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  };
  render();

  // Pinned context header at y = 1 shows "export class Widget {"; clicking it jumps to line 1.
  expect(hosted.pointerShape(10, 1, cols, rows)).toBe("pointer");
  hosted.mouse(0, 10, 1, false, rows, cols, 100);
  hosted.mouse(0, 10, 1, true, rows, cols, 110);
  expect(hosted.view!.reader.top).toBe(0);

  // Fold row 0 via chevron, render to populate fold pill, then click the pill to unfold.
  hosted.mouse(0, 0, 1, false, rows, cols, 200);
  hosted.mouse(0, 0, 1, true, rows, cols, 210);
  expect(hosted.view!.reader.folded.has(0)).toBe(true);
  const folded_frame = render();
  expect(folded_frame).toContain("⋯ 43 lines");
  const pill_x = hosted.view!.textColumn + "export class Widget {".length + 2;
  expect(hosted.pointerShape(pill_x, 1, cols, rows)).toBe("pointer");
  hosted.mouse(0, pill_x, 1, false, rows, cols, 300);
  hosted.mouse(0, pill_x, 1, true, rows, cols, 310);
  expect(hosted.view!.reader.folded.has(0)).toBe(false);
  render();

  // Click and drag along the line-number gutter past the bottom edge to select whole lines across screens!
  const gutter_x = 3;
  hosted.mouse(0, gutter_x, 3, false, rows, cols, 400); // line 3 (step_1)
  hosted.mouse(32, gutter_x, rows - 1, false, rows, cols, 410); // footer -> autoscroll down
  expect(hosted.autoscroll).toBe("down");
  expect(render()).toContain("▼ ");
  for (let i = 0; i < 10; i++) hosted.tick(rows, cols, 425 + i * filePane.autoscroll_ms);
  const gutter_copy = hosted.mouse(0, gutter_x, rows - 1, true, rows, cols, 700)!;
  const copied_lines = gutter_copy.split("\n");
  expect(copied_lines[0]).toBe(lines[2]);
  expect(copied_lines.length).toBeGreaterThan(18);
  expect(render()).toContain(`${copied_lines.length} lines`);

  // `y` copies the active selection again; first `Esc` clears selection instead of closing; second `Esc` closes.
  expect(hosted.key("y", rows)).toBe("");
  expect(hosted.takeCopy()).toBe(gutter_copy);
  expect(hosted.key("\x1b", rows)).toBe("");
  expect(hosted.key("y", rows)).toBe("");
  expect(hosted.takeCopy()).toBeNull();
  expect(hosted.key("\x1b", rows)).toBe(filePane.quit_request);

  // Horizontal wheel (button 67 / Shift+wheel 69) shifts right and clamps; `0` resets shift.
  hosted.mouse(67, 15, 5, false, rows, cols, 800);
  expect(hosted.view!.shift).toBe(4);
  hosted.mouse(65 | 4, 15, 5, false, rows, cols, 810);
  expect(hosted.view!.shift).toBe(8);
  hosted.key("0", rows);
  expect(hosted.view!.shift).toBe(0);

  // Clicking footer `e edit` and `q close` queues edit/quit requests.
  render();
  expect(hosted.pointerShape(1, rows - 1, cols, rows)).toBe("pointer");
  hosted.mouse(0, 10, rows - 1, false, rows, cols, 900); // "e edit"
  hosted.mouse(0, 10, rows - 1, true, rows, cols, 910);
  expect(hosted.takeRequest()).toBe(filePane.editRequest(hosted.view!.lineShown(rows)));
  hosted.mouse(0, 2, rows - 1, false, rows, cols, 920); // "q close"
  hosted.mouse(0, 2, rows - 1, true, rows, cols, 930);
  expect(hosted.takeRequest()).toBe(filePane.quit_request);
  panes.clear();
});

test("clicking the live/paused header badge toggles tail following, and wheel mid-drag updates selection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-log-"));
  dirs.push(dir);
  const path = join(dir, "server.log");
  writeFileSync(path, Array.from({ length: 100 }, (_, i) => `2026-11-08 INFO row-${i + 1}`).join("\n") + "\n");
  let woke = () => {};
  const panes = new filePane.Panes(() => woke());
  const ready = new Promise<void>(resolve => (woke = resolve));
  panes.sync([{ id: 4, view: { path, line: null, end_line: null, column: null } }], fileAccess.here);
  await ready;
  const hosted = panes.get(4)!;
  opened.push(hosted.view!.reader.source);
  const cols = 60,
    rows = 12;
  const w = new Writer();
  hosted.draw(w, 0, 0, cols, rows, null);
  expect(hosted.view!.reader.following).toBe(true);
  // Click the header "● following" badge near the right edge to pause, then click again to resume.
  expect(hosted.pointerShape(cols - 3, 0, cols, rows)).toBe("pointer");
  hosted.mouse(0, cols - 3, 0, false, rows, cols, 100);
  hosted.mouse(0, cols - 3, 0, true, rows, cols, 110);
  expect(hosted.view!.reader.following).toBe(false);
  hosted.draw(new Writer(), 0, 0, cols, rows, null);
  hosted.mouse(0, cols - 3, 0, false, rows, cols, 200);
  hosted.mouse(0, cols - 3, 0, true, rows, cols, 210);
  expect(hosted.view!.reader.following).toBe(true);

  // Scrolling the wheel up while dragging extends selection across scrolled rows without cancelling drag!
  const tx = hosted.view!.textColumn;
  hosted.mouse(0, tx + 20, 8, false, rows, cols, 300);
  hosted.mouse(32, tx + 16, 4, false, rows, cols, 310);
  hosted.mouse(64, tx + 16, 4, false, rows, cols, 320); // wheel up 3 rows mid-drag
  hosted.mouse(64, tx + 16, 4, false, rows, cols, 330); // wheel up 3 more rows mid-drag
  const copied = hosted.mouse(0, tx + 16, 4, true, rows, cols, 340)!;
  expect(copied.split("\n").length).toBeGreaterThanOrEqual(11);
  panes.clear();
});

test("horizontal scrolling reaches the end of lines longer than 4096 columns in code and tail modes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-long-"));
  dirs.push(dir);
  const long_line = "a".repeat(5990) + "END_MARKER";
  const plain = (s: string) => s.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  for (const name of ["wide.ts", "wide.log"]) {
    const path = join(dir, name);
    writeFileSync(path, long_line + "\n");
    const source = await Source.open(path, { follow: false });
    opened.push(source);
    const view = new filePane.View(new Reader(source, 1), 1);
    const cols = 60,
      rows = 8;
    view.draw(cols, rows);
    const text_w = cols - view.textColumn;
    expect(view.reader.maxVisibleWidth(filePane.View.body(rows), view.isCode, 100)).toBe(100);
    for (let i = 0; i < 800; i++) view.key("right", rows, cols);
    const expected_max_shift = long_line.length - text_w + 4;
    expect(view.shift).toBeGreaterThan(4096);
    expect(view.shift).toBe(expected_max_shift);
    expect(plain(view.draw(cols, rows))).toContain("END_MARKER");
    // Scrolling further right clamps at the line's end without advancing past it.
    view.key("right", rows, cols);
    expect(view.shift).toBe(expected_max_shift);
  }
});

test("footer shortcuts bind actions independently of translation spacing and wide characters", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-file-pane-i18n-"));
  dirs.push(dir);
  const code_path = join(dir, "a.ts"),
    log_path = join(dir, "a.log");
  writeFileSync(code_path, "function f() {\n  one();\n}\n");
  writeFileSync(log_path, "line 1\nline 2\n");
  const prev = i18n.language();
  try {
    i18n.setLanguage("ja");
    const code_source = await Source.open(code_path, { follow: false });
    opened.push(code_source);
    const code_view = new filePane.View(new Reader(code_source, 1), 1);
    const cols = 100,
      rows = 8;
    const frame = code_view.draw(cols, rows).replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    expect(frame).toContain("q 閉じる");
    expect(frame).toContain("Z すべて折りたたむ");
    expect(frame).toContain("g/G 先頭/末尾");
    let x = 1;
    const expected_code: [string, filePane.Key, filePane.Key?][] = [
      ["q 閉じる", "quit"],
      ["e 編集", "edit"],
      ["z 折りたたむ", "fold"],
      ["Z すべて折りたたむ", "fold_all"],
      ["space ページ送り", "page_down"],
      ["g/G 先頭/末尾", "top", "end"],
    ];
    for (let i = 0; i < expected_code.length; i++) {
      if (i > 0) {
        expect(code_view.footerItemAt(x, rows - 1, rows)).toBeNull();
        x += 2;
      }
      const [text, key, second] = expected_code[i],
        w = displayWidth(text);
      expect(code_view.footerItemAt(x, rows - 1, rows)?.key).toBe(key);
      expect(code_view.footerItemAt(x + w - 1, rows - 1, rows)?.key).toBe(second ?? key);
      x += w;
    }
    // Clicking "Z すべて折りたたむ" folds all blocks in the standalone view.
    const fold_all_x = 1 + displayWidth("q 閉じる  e 編集  z 折りたたむ  ") + 2;
    code_view.mouse(0, fold_all_x, rows - 1, false, rows, cols);
    code_view.mouse(0, fold_all_x, rows - 1, true, rows, cols);
    expect(code_view.reader.folded).toEqual(new Set([0]));

    const log_source = await Source.open(log_path, { follow: false });
    opened.push(log_source);
    const log_view = new filePane.View(new Reader(log_source), null);
    log_view.draw(cols, rows);
    const follow_x = 1 + displayWidth("q 閉じる  e 編集  ") + 1;
    expect(log_view.footerItemAt(follow_x, rows - 1, rows)?.key).toBe("follow");
    expect(log_view.reader.following).toBe(true);
    log_view.mouse(0, follow_x, rows - 1, false, rows, cols);
    log_view.mouse(0, follow_x, rows - 1, true, rows, cols);
    expect(log_view.reader.following).toBe(false);
  } finally {
    i18n.setLanguage(prev);
  }
});
