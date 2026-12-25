import { expect, test } from "bun:test";
import * as cardState from "./trick_card_state";
import * as trickCard from "./trick_card";
import * as elements from "./trick_elements";
import { Rect } from "./layout";

const ui = elements.ui,
  button = (slot: string) => ui.button(slot.toUpperCase(), () => {}, { slot }),
  columns = { a: 18, b: 21 };
type Options = { open?: string; content?: elements.Content; drawn?: boolean };
function item(trick: "a" | "b", { open, content, drawn = true }: Options = {}): cardState.Item {
  const node = content ?? ui.column("Some text to read here", ui.row(button("yes"), button("no")));
  return {
    trick,
    card: {
      title: [{ text: trick }],
      ...(open ? { open } : {}),
      content: elements.encode(node, undefined, true).content,
    },
    anchor: drawn ? new Rect(columns[trick], 0, 2, 1) : null,
  };
}
const area = new Rect(30, 1, 70, 29);
/** Draws a frame each time the world changes, as the viewer does. */
function world(...items: cardState.Item[]) {
  const s = new cardState.State();
  let window: cardState.Window = { area, cols: 100, rows: 30, blocked: false };
  const at = (now: number, next?: cardState.Item[], change?: Partial<cardState.Window>) => {
    if (next) items = next;
    if (change) window = { ...window, ...change };
    return s.update(items, window, now);
  };
  const symbol = (trick: "a" | "b") => [columns[trick], 0] as const;
  /** The middle of a button on screen. */
  const spot = (slot: string) => {
    const card = s.card!,
      found = trickCard.buttons(card.layout).find(b => b.slot === slot)!;
    return [card.rect.x + 2 + found.x + 1, card.rect.y + 2 + found.line - card.offset] as const;
  };
  const free = () => [s.card!.rect.x + 2, s.card!.rect.y + 2] as const;
  const close = () => [s.card!.rect.x + s.card!.rect.w - 3, s.card!.rect.y + 1] as const;
  at(0);
  return { s, at, symbol, spot, free, close };
}

test("hovering a symbol for a second opens its card until the pointer leaves both", () => {
  const { s, at, symbol, free } = world(item("a"));
  s.move(...symbol("a"), 0);
  expect(at(999)).toBeNull();
  expect(s.due()).toBe(1000);
  expect(at(1000)).toMatchObject({ trick: "a", held: false, focus: null });
  expect(s.due()).toBe(Infinity);
  expect(s.move(...free(), 1100)).toBe(true);
  expect(at(5000)?.trick).toBe("a");
  expect(s.move(80, 20, 5100)).toBe(false);
  expect(at(5100)).toBeNull();
  s.move(...symbol("a"), 6000);
  s.leave();
  expect(at(9000)).toBeNull();
});

test("a click holds the card, a second one closes it until the pointer comes back", () => {
  const { s, at, symbol } = world(item("a"));
  s.move(...symbol("a"), 0);
  expect(s.click(...symbol("a"), 10)).toEqual({ kind: "taken" });
  expect(at(10)).toMatchObject({ held: true, focus: "yes" });
  expect(s.click(...symbol("a"), 500)).toEqual({ kind: "taken" });
  expect(s.held).toBe(false);
  s.move(...symbol("a"), 600);
  expect(at(5000)).toBeNull();
  s.move(80, 20, 5000);
  s.move(...symbol("a"), 5100);
  expect(at(6100)?.trick).toBe("a");
});

test("a click on a free spot holds a card that isn't held", () => {
  const { s, at, free } = world(item("a", { open: "q1" }));
  expect(s.click(...free(), 10)).toEqual({ kind: "taken" });
  expect(at(10)).toMatchObject({ held: true, focus: "yes" });
});

test("a question opens its card without the keys", () => {
  const { s, at } = world(item("a"));
  expect(at(10)).toBeNull();
  expect(at(20, [item("a", { open: "q1" })])).toMatchObject({ trick: "a", held: false, focus: null });
  expect(s.held).toBe(false);
  expect(s.key("press", 5000)).toBeNull();
});

test("a dismissed question stays away, a new one doesn't", () => {
  const { s, at, symbol } = world(item("a", { open: "q1" }));
  s.hold(null, 10);
  s.key("esc", 20);
  expect(at(20)).toBeNull();
  expect(at(30, [item("a")])).toBeNull();
  expect(at(40, [item("a", { open: "q1" })])).toBeNull();
  expect(at(50, [item("a", { open: "q2" })])?.trick).toBe("a");
  expect(at(60, [item("a", { open: "q1" })])).toBeNull();
  s.click(...symbol("a"), 70);
  expect(at(70)).toMatchObject({ trick: "a", held: true });
});

test("Esc, the ×, a second click and a click outside dismiss a question", () => {
  const ways: [boolean, (w: ReturnType<typeof world>) => unknown, unknown][] = [
    [true, w => w.s.key("esc", 20), null],
    [true, w => w.s.click(...w.close(), 20), { kind: "taken" }],
    [false, w => w.s.click(...w.close(), 20), { kind: "taken" }],
    [true, w => w.s.click(80, 25, 20), { kind: "outside" }],
    [true, w => w.s.click(...w.symbol("a"), 20), { kind: "taken" }],
  ];
  for (const [held, dismiss, result] of ways) {
    const w = world(item("a", { open: "q1" }));
    if (held) w.s.hold(null, 10);
    expect(dismiss(w)).toEqual(result);
    expect(w.s.card).toBeNull();
    expect(w.at(5000)).toBeNull();
  }
});

test("a menu, a lost connection and letting go of the keys leave the question open", () => {
  const items = [item("a", { open: "q1" })];
  const { s, at } = world(...items);
  s.hold(null, 10);
  expect(at(20, items, { blocked: true })).toBeNull();
  expect(s.held).toBe(false);
  expect(at(30, items, { blocked: false })).toMatchObject({ trick: "a", held: false });
  s.hold(null, 40);
  expect(at(50, [])).toBeNull();
  expect(at(60, items)).toMatchObject({ trick: "a", held: false });
  s.hold(null, 70);
  s.release();
  expect(s.card).toMatchObject({ trick: "a", held: false, focus: null });
  expect(at(80)).toMatchObject({ trick: "a", held: false });
});

test("under a menu a symbol takes no click", () => {
  const { s, at, symbol } = world(item("a"));
  at(10, undefined, { blocked: true });
  expect(s.click(...symbol("a"), 20)).toBeNull();
  s.move(...symbol("a"), 30);
  expect(at(5000)).toBeNull();
  expect(at(5010, undefined, { blocked: false })).toBeNull();
});

test("a click elsewhere leaves a question that isn't held", () => {
  const { s, at } = world(item("a", { open: "q1" }));
  expect(s.click(80, 25, 10)).toBeNull();
  expect(at(10)?.trick).toBe("a");
});

test("a new question takes over a held card, with no button focused and presses paused", () => {
  const { s, at, symbol } = world(item("a"));
  s.click(...symbol("a"), 0);
  expect(at(2000, [item("a", { open: "q1" })])).toMatchObject({ held: true, focus: null });
  s.key("tab", 2100);
  expect(at(2100)?.focus).toBe("yes");
  expect(s.key("press", 2300)).toBeNull();
  expect(s.key("press", 3000)).toBe("0");
  expect(at(4000, [item("a", { open: "q2" })])).toMatchObject({ held: true, focus: null });
});

test("a click counts a second after the question came or went", () => {
  const { s, at, spot, symbol } = world(item("a", { open: "q1" }));
  expect(s.click(...spot("no"), 999)).toEqual({ kind: "taken" });
  expect(s.click(...spot("no"), 1000)).toEqual({ kind: "press", action: "1" });
  expect(s.held).toBe(false);
  s.move(...symbol("a"), 2000);
  at(3000);
  expect(at(4000, [item("a")])?.trick).toBe("a");
  expect(s.click(...spot("yes"), 4999)).toEqual({ kind: "taken" });
  expect(s.click(...spot("yes"), 5000)).toEqual({ kind: "press", action: "0" });
});

test("after the last answer the card is as it was before the question", () => {
  const asked = [item("a", { open: "q1" })],
    idle = [item("a")];
  const answered = world(...asked);
  answered.s.hold(null, 0);
  answered.at(10, [item("a", { open: "q2" })]);
  expect(answered.at(20, idle)).toBeNull();
  expect(answered.s.held).toBe(false);
  const reading = world(...idle);
  reading.s.click(...reading.symbol("a"), 0);
  reading.at(10, asked);
  expect(reading.at(20, idle)).toMatchObject({ held: true });
});

test("arrows go by row, Tab goes through all", () => {
  const content = ui.column(
    ui.row(button("a"), button("b"), "text"),
    "no buttons here",
    ui.row("      ", button("c"), "x"),
  );
  const { s, at, symbol } = world(item("a", { content }));
  s.click(...symbol("a"), 0);
  const go = (...keys: cardState.Key[]) => {
    for (const key of keys) s.key(key, 10);
    return at(10)?.focus;
  };
  expect(go("right")).toBe("b");
  expect(go("right")).toBe("b");
  expect(go("down")).toBe("c");
  expect(go("down", "left")).toBe("c");
  // c is nearer to b than to a.
  expect(go("up")).toBe("b");
  expect(go("up", "left")).toBe("a");
  expect(go("backtab")).toBe("c");
  expect(go("tab")).toBe("a");
});

test("focus follows a button's name and goes when the button does", () => {
  const list = (...names: string[]) => item("a", { content: ui.column(...names.map(button)) });
  const { s, at, symbol } = world(list("x", "y", "z"));
  s.click(...symbol("a"), 0);
  s.key("down", 10);
  expect(at(10)?.focus).toBe("y");
  expect(at(20, [list("y", "z")])?.focus).toBe("y");
  expect(at(30, [list("z")])).toMatchObject({ held: true, focus: null });
  expect(s.key("press", 2000)).toBeNull();
  s.key("down", 2010);
  expect(at(2010)?.focus).toBe("z");
});

test("one card shows at a time, and another trick's question waits", () => {
  const a = item("a", { open: "q1" }),
    b = item("b", { open: "q1" });
  const { s, at, symbol } = world(b);
  // b asked first and keeps its place although a comes before it.
  expect(at(10, [a, b])?.trick).toBe("b");
  s.move(...symbol("a"), 100);
  expect(at(1100)?.trick).toBe("a");
  s.move(80, 20, 1200);
  expect(at(1200)?.trick).toBe("b");
  s.hold(null, 1300);
  s.key("esc", 1400);
  expect(s.card?.trick).toBe("a");
  expect(s.held).toBe(false);
});

test("a viewer remembers the last 64 questions it dismissed", () => {
  const { s, at } = world();
  for (let i = 0; i < 65; i++) {
    expect(at(i, [item("a", { open: `q${i}` })])).not.toBeNull();
    s.hold(null, i);
    s.key("esc", i);
  }
  expect(at(100, [item("a", { open: "q1" })])).toBeNull();
  expect(at(101, [item("a", { open: "q0" })])).not.toBeNull();
});

test("a card without buttons can be held and closed", () => {
  const { s, at, symbol } = world(item("a", { content: "just text" }));
  s.click(...symbol("a"), 0);
  expect(at(0)).toMatchObject({ held: true, focus: null });
  for (const key of ["tab", "down", "left", "press"] as const) expect(s.key(key, 2000)).toBeNull();
  s.key("esc", 2100);
  expect(at(2100)).toBeNull();
});

test("an Enter held down opens a card or answers once, not both", () => {
  const { s } = world(item("a"));
  // A terminal repeats a key only after a longer first wait.
  s.hold("a", 1000, true);
  for (const now of [1660, 1700, 1740]) expect(s.key("press", now)).toBeNull();
  expect(s.key("press", 2100)).toBe("0");
  for (const now of [2600, 2640, 2680]) expect(s.key("press", now)).toBeNull();
  expect(s.key("press", 3000)).toBe("0");
  // Another key in between: not the same press any more.
  s.key("tab", 3100);
  expect(s.key("press", 3200)).toBe("1");
});

test("opened by a click, a card takes Enter at once", () => {
  const { s, symbol } = world(item("a"));
  s.click(...symbol("a"), 1000);
  expect(s.key("press", 1100)).toBe("0");
});

test("the rest of an Enter held down is known after its card closed", () => {
  const { s, at } = world(item("a", { open: "q1" }));
  s.hold(null, 100);
  expect(s.key("press", 2000)).toBe("0");
  expect(at(2050, [item("a")])).toBeNull();
  expect(s.trails("press", 2500)).toBe(true);
  expect(s.trails("press", 2540)).toBe(true);
  expect(s.trails("press", 2900)).toBe(false);
  s.hold("a", 3000);
  s.key("press", 3000);
  s.key("esc", 3100);
  expect(s.trails("press", 3200)).toBe(false);
});

test("a card stays put for clicks while the screen shows something else", () => {
  const { s, at, spot } = world(item("a", { open: "q1" }));
  const button = spot("yes");
  s.suspend();
  expect(s.card).toBeNull();
  expect(s.click(...button, 5000)).toBeNull();
  expect(at(5010)?.trick).toBe("a");
});

test("a shrinking window keeps the card inside and its focused button in view", () => {
  const content = ui.column(...Array.from({ length: 18 }, (_, i) => button(`b${i}`)));
  const { s, at, symbol } = world(item("a", { content }));
  s.click(...symbol("a"), 0);
  s.key("backtab", 10);
  expect(at(10)).toMatchObject({ focus: "b17", offset: 0 });
  const card = at(20, undefined, { rows: 14 })!;
  expect(card.rect.y + card.rect.h).toBeLessThanOrEqual(14);
  expect(card.offset + card.shown).toBe(18);
  // Too small for any card, it must not keep the keys.
  expect(at(30, undefined, { rows: 11 })).toBeNull();
  expect(s.held).toBe(false);
});

test("the wheel scrolls the card under the pointer, and keys bring their button into view", () => {
  const content = ui.column(button("top"), ...Array(30).fill("text"), button("end"));
  const { s, at, symbol, free } = world(item("a", { content }));
  s.click(...symbol("a"), 0);
  expect(s.wheel(80, 25, 3)).toBe(false);
  expect(s.wheel(...free(), 3)).toBe(true);
  expect(at(10)?.offset).toBe(3);
  s.wheel(...free(), 100);
  expect(at(20)?.offset).toBe(32 - 19);
  s.wheel(...free(), -100);
  expect(at(30)?.offset).toBe(0);
  s.key("down", 40);
  expect(at(40)).toMatchObject({ focus: "end", offset: 32 - 19 });
});

test("Enter shows a button scrolled out of view instead of pressing it", () => {
  const content = ui.column(button("top"), ...Array(30).fill("text"), button("end"));
  const { s, at, symbol, free } = world(item("a", { content }));
  s.click(...symbol("a"), 0);
  s.wheel(...free(), 5);
  expect(at(10)).toMatchObject({ focus: "top", offset: 5 });
  expect(s.key("press", 1000)).toBeNull();
  expect(at(1000)).toMatchObject({ focus: "top", offset: 0 });
  expect(s.key("press", 2000)).toBe("0");
});

test("without its symbol on screen only a question shows", () => {
  const { s, at, symbol } = world(item("a"));
  s.click(...symbol("a"), 0);
  expect(at(10, [item("a", { drawn: false })])).toBeNull();
  expect(s.held).toBe(false);
  expect(at(20, [item("a", { drawn: false, open: "q1" })])?.rect).toMatchObject({ x: 31, y: 2 });
});
