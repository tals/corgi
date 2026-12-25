import { expect, test } from "bun:test";
import * as trickCard from "./trick_card";
import * as elements from "./trick_elements";
import * as tricks from "./tricks";
import type * as trickUi from "./trick_ui";
import { Rect } from "./layout";
import { Writer, displayWidth } from "./text";
import { Terminal } from "./pane/terminal";

const ui = elements.ui,
  none = () => {};
function make(content: elements.Content, title = "T", note?: string): tricks.Card {
  return {
    title: [{ text: title }],
    ...(note ? { note: [{ text: note }] } : {}),
    content: elements.encode(content, undefined, true).content,
  };
}
const symbol = (x: number) => new Rect(x, 0, 2, 1),
  area = new Rect(30, 1, 70, 29);
/** The whole screen with only the card on it. */
function screen(card: trickCard.Card, cols = 100, rows = 30): string[] {
  const terminal = new Terminal(cols, rows),
    w = new Writer();
  try {
    trickCard.draw(w, card, null, 0);
    terminal.feed(w.s);
    return terminal.text().split("\n");
  } finally {
    terminal.destroy();
  }
}
/** A laid out line as text, without the padding after its last part. */
function line(layout: trickCard.Layout, index: number): string {
  const found = layout.lines[index];
  if (found.kind === "rule") return "rule";
  let text = "";
  for (const part of found.parts) {
    const label = part.spans.map(span => span.text).join("");
    text = text.padEnd(part.x) + (part.button ? `[ ${label} ]` : label);
  }
  return text;
}

test("a card draws its frame, title, rule and right edge", () => {
  const card = make(
    ui.column(
      ui.row("From trurl pane 12 Debaser run", ui.gap(), "as reported"),
      ui.rule(),
      "rsync is missing in the image. Shall I go on without it?",
      ui.row(ui.button("Allow both directions", none), ui.button("Refuse", none), ui.gap(), ui.button("More", none)),
    ),
    "First contact",
    "1 of 3",
  );
  const placed = trickCard.place("a", card, symbol(18), area, 100, 30)!;
  expect(placed.rect).toEqual(new Rect(18, 1, 60, 7));
  expect(
    screen(placed)
      .slice(1, 8)
      .map(row => row.slice(18).trimEnd()),
  ).toEqual([
    "╭──────────────────────────────────────────────────────────╮",
    "│ First contact                                  1 of 3  × │",
    "│ From trurl pane 12 Debaser run               as reported │",
    "├──────────────────────────────────────────────────────────┤",
    "│ rsync is missing in the image. Shall I go on without it? │",
    "│ [ Allow both directions ] [ Refuse ]            [ More ] │",
    "╰──────────────────────────────────────────────────────────╯",
  ]);
});

test("a narrow card shortens text and never drops a button", () => {
  const card = make(ui.row("A long explanation", ui.gap(), ui.button("Allow", none), ui.button("Refuse", none)));
  expect(line(trickCard.layout(card, 50), 0)).toBe("A long explanation            [ Allow ] [ Refuse ]");
  expect(line(trickCard.layout(card, 30), 0)).toBe("A long e… [ Allow ] [ Refuse ]");
  const narrow = trickCard.layout(card, 16);
  expect(line(narrow, 0)).toBe("A lon… [ Allow ]");
  expect(line(narrow, 1)).toBe("[ Refuse ]");
  expect(trickCard.buttons(narrow).map(button => button.line)).toEqual([0, 1]);
  const one = make(ui.button("Allow both directions", none));
  expect(line(trickCard.layout(one, 12), 0)).toBe("[ Allow b… ]");
  // The longest text gives way first.
  const two = make(ui.row("short", "a much longer text"));
  expect(line(trickCard.layout(two, 14), 0)).toBe("short a much …");
});

test("several gaps share all of a row's free room", () => {
  const card = make(ui.row("a", ui.gap(), "b", ui.gap(), "c", ui.gap(), ui.button("Go", none)));
  for (const width of [20, 21, 22, 23, 24]) {
    const text = line(trickCard.layout(card, width), 0);
    expect(text).toHaveLength(width);
    expect(text.endsWith("[ Go ]")).toBe(true);
  }
});

test("buttons in a column keep their labels when the row is narrow", () => {
  const card = make(
    ui.row(
      ui.column(ui.button("Allow", none), ui.button("Refuse", none)),
      ui.button("A very long action button", none),
    ),
  );
  const narrow = trickCard.layout(card, 26);
  expect([0, 1, 2].map(i => line(narrow, i))).toEqual(["[ Allow ]", "[ Refuse ]", "[ A very long action bu… ]"]);
  expect(trickCard.buttons(narrow).map(button => button.w)).toEqual([9, 10, 26]);
  // Text beside them gives way first, and gets its room back on a line of its own.
  const text = make(ui.row(ui.column("Some explanation", ui.button("Allow", none)), ui.button("Refuse", none)));
  expect(line(trickCard.layout(text, 22), 0)).toBe("Some expla… [ Refuse ]");
  const wrapped = trickCard.layout(text, 16);
  expect([0, 1, 2].map(i => line(wrapped, i))).toEqual(["Some explanation", "[ Allow ]", "[ Refuse ]"]);
});

test("the title keeps its room before the note", () => {
  const card = make("x", "Messages from machines", "1-6 of 12");
  const placed = trickCard.place("a", card, symbol(0), area, 34, 20)!;
  const row = screen(placed, 34, 20)[2];
  expect(row).toContain("Messages from machines");
  expect(row.trimEnd().endsWith("× │")).toBe(true);
});

test("columns inside a row keep their lines below each other", () => {
  const card = make(ui.row(ui.column("ab", "c"), ui.column("x", ui.button("Go", none)), "end"));
  const layout = trickCard.layout(card, 40);
  expect(layout.lines).toHaveLength(2);
  expect(line(layout, 0)).toBe("ab x      end");
  expect(line(layout, 1)).toBe("c  [ Go ]");
});

test("wide characters and icons keep the frame's right edge in its column", () => {
  const card = make(
    ui.column(
      "界".repeat(40),
      "a" + "界".repeat(40),
      ui.row(ui.icon("brand:claude"), "界界界界界界界界界界界界界", ui.gap(), ui.button("猫", none)),
    ),
  );
  for (const cols of [32, 33, 60]) {
    const placed = trickCard.place("a", card, symbol(2), area, cols, 20)!,
      terminal = new Terminal(cols, 20),
      w = new Writer();
    try {
      trickCard.draw(w, placed, null, 0);
      terminal.feed(w.s);
      const rows = terminal.text().split("\n");
      for (let y = placed.rect.y + 1; y < placed.rect.y + placed.rect.h - 1; y++) {
        const row = rows[y].trimEnd();
        expect(row.endsWith("│")).toBe(true);
        expect(displayWidth(row)).toBe(placed.rect.x + placed.rect.w);
      }
    } finally {
      terminal.destroy();
    }
  }
});

test("a card stays inside the window and says how much it hides", () => {
  const card = make(ui.column(...Array.from({ length: 30 }, (_, i) => `line ${i}`)));
  const placed = trickCard.place("a", card, symbol(90), area, 100, 24)!;
  expect(placed.rect.x + placed.rect.w).toBe(99);
  expect([placed.rect.y, placed.rect.h, placed.shown]).toEqual([1, 22, 19]);
  expect(screen({ ...placed, rect: new Rect(10, 1, 40, 22) }, 100, 24)[22]).toContain("↓ 11 more");
  const scrolled = screen({ ...placed, rect: new Rect(10, 1, 40, 22), offset: 2 }, 100, 24);
  expect(scrolled[1]).toContain("↑ 2 more");
  expect(scrolled[22]).toContain("↓ 9 more");
  expect(scrolled[3]).toContain("line 2");
  expect(trickCard.place("a", card, symbol(2), area, 31, 24)).toBeNull();
  expect(trickCard.place("a", card, symbol(2), area, 32, 11)).toBeNull();
  expect(trickCard.place("a", card, symbol(2), area, 32, 12)!.rect.h).toBe(10);
  // Without a symbol on screen it opens at the panes' top left.
  expect(trickCard.place("a", card, null, area, 100, 30)!.rect).toMatchObject({ x: 31, y: 2 });
  const wide = trickCard.place("a", make("x".repeat(200)), symbol(2), area, 200, 30)!;
  expect(wide.rect.w).toBe(76);
});

test("hits tell the ×, a button and the free cells apart", () => {
  const card = make(ui.column("text", ui.row(ui.button("Yes", none, { slot: "yes" }), ui.gap(), "z")), "A long title");
  const placed = trickCard.place("a", card, symbol(10), area, 100, 30)!,
    { x, y, w } = placed.rect;
  expect(trickCard.hit(placed, x + w - 3, y + 1)).toEqual({ kind: "close" });
  expect(trickCard.hit(placed, x + 2, y + 3)).toEqual({ kind: "button", action: "0", slot: "yes" });
  expect(trickCard.hit(placed, x + 8, y + 3)).toEqual({ kind: "button", action: "0", slot: "yes" });
  expect(trickCard.hit(placed, x + 9, y + 3)).toEqual({ kind: "card" });
  expect(trickCard.hit(placed, x + 2, y + 2)).toEqual({ kind: "card" });
  expect(trickCard.hit(placed, x - 1, y + 3)).toBeNull();
  // A scrolled card's hidden button is out of reach.
  expect(trickCard.hit({ ...placed, offset: 1, shown: 1 }, x + 2, y + 2)).toMatchObject({ kind: "button" });
  expect(trickCard.hit({ ...placed, offset: 0, shown: 1 }, x + 2, y + 3)).toEqual({ kind: "card" });
});

test("only the focused button is in reverse video, and icons are placed as pictures", () => {
  const card = make(ui.row(ui.icon("brand:claude"), ui.button("Yes", none), ui.button("No", none)));
  const placed = trickCard.place("a", card, symbol(10), area, 100, 30)!,
    w = new Writer(),
    icons: trickUi.Icon[] = [];
  trickCard.draw(w, { ...placed, focus: "1" }, icons, 5);
  expect(w.s.split("\x1b[7m")).toHaveLength(2);
  expect(w.s.split("\x1b[7m")[1].split("\x1b[27m")[0]).toContain("No");
  expect(icons).toEqual([{ brand: "claude", x: placed.rect.x + 2, y: placed.rect.y + 2, covered: 5 }]);
});
