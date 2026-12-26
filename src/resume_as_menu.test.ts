import { expect, test } from "bun:test";
import * as palette from "./palette";
import * as resumeAsMenu from "./resume_as_menu";
import type { ResumeEntry } from "./protocol";
import { Terminal } from "./pane/terminal";
import { Writer } from "./text";

const entries: ResumeEntry[] = [
  { row: "claude", name: "Claude", account: "work", model: "", yolo: false },
  { row: "claude/home", name: "Claude home", account: "home", model: "opus", yolo: true },
  { row: "claude/fast", name: "Fast", account: "work", model: "sonnet", yolo: false },
];
const menu = (anchor_x = 10, anchor_y = 4) => new resumeAsMenu.Menu(7, entries, anchor_x, anchor_y);
/** The rows `list` draws on a `cols` × `rows` screen. */
function screen(list: resumeAsMenu.Menu, cols: number, rows: number): string[] {
  const w = new Writer(),
    terminal = new Terminal(cols, rows);
  try {
    list.draw(w, cols, rows);
    terminal.feed(w.buffered());
    return terminal.text().split("\n");
  } finally {
    terminal.destroy();
  }
}

test("each entry shows its name, account and model, Auto without one, and YOLO only when set", () => {
  const choices = menu().choices();
  expect(choices.map(choice => choice.text)).toEqual(["Claude", "Claude home", "Fast"]);
  expect(choices.map(choice => choice.note)).toEqual(["work · Auto", "home · opus · YOLO", "work · sonnet"]);
  expect(choices[0].runs).toEqual([["work · Auto", "faint"]]);
  expect(choices[1].runs).toEqual([
    ["home · opus", "faint"],
    [" · ", "faint"],
    ["YOLO", "warm"],
  ]);
  for (const choice of choices) expect(choice.runs!.map(([part]) => part).join("")).toBe(choice.note);
  expect(choices.some(choice => choice.current)).toBe(false);
});

test("the cursor hovers its row, wraps both ways and picks the entry", () => {
  const list = menu();
  expect(list.choices().map(choice => choice.hovered)).toEqual([true, false, false]);
  expect(list.chosen()).toBe(entries[0]);
  list.move(false);
  expect(list.cursor).toBe(2);
  expect(list.chosen()).toBe(entries[2]);
  list.move(true);
  expect(list.cursor).toBe(0);
  list.move(true);
  expect(list.choices().map(choice => choice.hovered)).toEqual([false, true, false]);
  expect(list.chosen()).toBe(entries[1]);
  const empty = new resumeAsMenu.Menu(7, [], 0, 0);
  empty.move(true);
  expect(empty.cursor).toBe(0);
  expect(empty.chosen()).toBeNull();
});

test("the list opens where the agent's menu was and stays on the screen", () => {
  const list = menu(),
    b = list.bounds(80, 24);
  expect([b.x, b.y, b.h]).toEqual([10, 4, 5]);
  expect(b.w).toBeGreaterThan(0);
  const edge = menu(78, 22).bounds(80, 24);
  expect(edge.x + edge.w).toBe(80);
  expect(edge.y + edge.h).toBe(24);
  // A screen smaller than the list keeps the box at the origin.
  const tiny = menu(5, 5).bounds(12, 3);
  expect([tiny.x, tiny.y, tiny.w, tiny.h]).toEqual([0, 0, 12, 3]);
});

test("a click inside the box picks the entry on its row, the border and outside pick none", () => {
  const list = menu(),
    b = list.bounds(80, 24);
  expect(list.hit(80, 24, b.x + 2, b.y + 1)).toBe(0);
  expect(list.hit(80, 24, b.x + 2, b.y + 3)).toBe(2);
  expect(list.hit(80, 24, b.x + 2, b.y)).toBeNull();
  expect(list.hit(80, 24, b.x + 2, b.y + b.h - 1)).toBeNull();
  expect(list.hit(80, 24, b.x, b.y + 1)).toBeNull();
  expect(list.hit(80, 24, b.x + b.w - 1, b.y + 1)).toBeNull();
  expect(list.hit(80, 24, b.x + b.w + 3, b.y + 1)).toBeNull();
});

test("the list draws every entry with its note, YOLO in warm", () => {
  const list = menu(),
    b = list.bounds(80, 24),
    rows = screen(list, 80, 24);
  expect(rows[b.y + 1]).toContain("Claude");
  expect(rows[b.y + 1]).toContain("work · Auto");
  expect(rows[b.y + 2]).toContain("Claude home");
  expect(rows[b.y + 2]).toContain("home · opus · YOLO");
  expect(rows[b.y + 3]).toContain("Fast");
  expect(rows[b.y + 3]).toContain("work · sonnet");
  const w = new Writer();
  list.draw(w, 80, 24);
  expect(w.s).toContain(palette.fg("warm") + "YOLO");
  // Too small a screen draws nothing.
  const none = new Writer();
  list.draw(none, 6, 2);
  expect(none.s).toBe("");
});

test("on a narrow screen the account and model shorten, and YOLO stays in warm", () => {
  const list = menu(0, 0),
    rows = screen(list, 30, 10),
    w = new Writer();
  expect(rows[2]).toContain("Claude home");
  expect(rows[2]).toContain("… · YOLO");
  list.draw(w, 30, 10);
  expect(w.s).toContain(palette.fg("warm") + "YOLO");
  // Too narrow for the account at all: YOLO alone.
  expect(screen(list, 24, 10)[2]).toContain("YOLO");
});

test("a list taller than the screen scrolls to keep the cursor's entry shown", () => {
  const list = menu(0, 0);
  expect(list.bounds(80, 4).h).toBe(4);
  let rows = screen(list, 80, 4);
  expect([rows[1], rows[2]].map(row => row.includes("work · Auto"))).toEqual([true, false]);
  expect(list.hit(80, 4, 2, 2)).toBe(1);
  list.move(true);
  list.move(true);
  rows = screen(list, 80, 4);
  expect(rows[1]).toContain("home · opus · YOLO");
  expect(rows[2]).toContain("work · sonnet");
  expect(list.hit(80, 4, 2, 1)).toBe(1);
  expect(list.hit(80, 4, 2, 2)).toBe(2);
  // Wrapping to the first entry scrolls back up.
  list.move(true);
  expect(screen(list, 80, 4)[1]).toContain("work · Auto");
  expect(list.hit(80, 4, 2, 1)).toBe(0);
});
