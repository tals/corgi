import * as trickCard from "./trick_card";
import type * as tricks from "./tricks";
import type { Rect } from "./layout";

/** How long the pointer rests on a symbol before its card opens. */
export const hover_ms = 1000;
/** How long presses wait once a card asks something else than before: they
 * were meant for what it showed until then. */
export const settle_ms = 1000;
/** Enter held down comes as presses: the second within the first of these,
 * after the keyboard's initial delay, and the rest within the other. */
export const first_repeat_ms = 700;
export const repeat_ms = 300;
/** Dismissed questions remembered for each trick. */
export const max_dismissed = 64;

/** A title item with a card. `anchor` is its symbol, or null while the title row doesn't show it. */
export interface Item {
  trick: string;
  card: tricks.Card;
  anchor: Rect | null;
}
export interface Window {
  /** The panes'. */
  area: Rect;
  cols: number;
  rows: number;
  /** One of Corgi's own menus or dialogs is open. */
  blocked: boolean;
}
export type Key = "up" | "down" | "left" | "right" | "tab" | "backtab" | "press" | "esc";
/** What a click did: a button's action to send, something of the card's own,
 * or closing a held card from outside, after which the click goes on. */
export type Click = { kind: "press"; action: string } | { kind: "taken" } | { kind: "outside" } | null;

/** Which title item's card shows in this viewer, why, and what has its keys:
 * the one held, else the one hovered, else one with an open question. */
export class State {
  card: trickCard.Card | null = null;
  private items: Item[] = [];
  private window: Window | null = null;
  private now = 0;
  /** `for_question` holds end with the question; `open` is the one last seen. */
  private hold_on: { trick: string; for_question: boolean; open?: string } | null = null;
  private hover: { trick: string; since: number } | null = null;
  /** Whose question shows, so that a later one of another trick waits. */
  private asking: string | null = null;
  private dismissed = new Map<string, string[]>();
  private pointer: { x: number; y: number } | null = null;
  /** The symbol whose card was just closed: hover waits until the pointer leaves it. */
  private closed: string | null = null;
  private seen: { trick: string; open?: string } | null = null;
  private settled = -Infinity;
  /** The last Enter and whether it was a repeat, until another key or a click. */
  private run: { at: number; repeating: boolean } | null = null;
  private focus: string | null = null;
  private offset = 0;
  /** Scroll to the focused button in the next update. */
  private reveal = false;

  get held(): boolean {
    return this.hold_on !== null;
  }
  update(items: Item[], window: Window, now: number): trickCard.Card | null {
    this.items = items;
    this.window = window;
    return this.refresh(now);
  }
  /** Something else takes the whole screen: no card shows until the next update. */
  suspend(): void {
    if (!this.window) return;
    this.window = { ...this.window, blocked: true };
    this.refresh(this.now);
  }
  private refresh(now: number): trickCard.Card | null {
    this.now = now;
    const window = this.window;
    if (!window) return null;
    const held = this.hold_on && this.item(this.hold_on.trick);
    if (this.hold_on) {
      const { for_question, open } = this.hold_on;
      if (!held || window.blocked || (for_question && open !== undefined && held.card.open === undefined))
        this.hold_on = null;
      else this.hold_on.open = held.card.open;
    }
    if (this.hover && (window.blocked || !this.item(this.hover.trick)?.anchor)) this.hover = null;
    const item = window.blocked ? null : this.choose(now);
    const placed =
      item && (item.anchor || this.pending(item))
        ? trickCard.place(item.trick, item.card, item.anchor, window.area, window.cols, window.rows)
        : null;
    if (!item || !placed) {
      this.hold_on = null;
      this.seen = null;
      this.focus = null;
      return (this.card = null);
    }
    const open = item.card.open,
      { trick } = item;
    if (this.seen?.trick !== trick) {
      this.focus = null;
      this.offset = 0;
      if (!this.held && !this.hovers(now)) this.settled = now + settle_ms;
    } else if (this.seen.open !== open) {
      this.focus = null;
      this.settled = now + settle_ms;
    }
    this.seen = { trick, open };
    const buttons = trickCard.buttons(placed.layout),
      focused = this.held ? buttons.find(button => button.slot === this.focus) : undefined;
    this.focus = focused?.slot ?? null;
    const last = placed.layout.lines.length - placed.shown;
    if (focused && (this.reveal || this.card?.shown !== placed.shown)) {
      if (focused.line < this.offset) this.offset = focused.line;
      else if (focused.line >= this.offset + placed.shown) this.offset = focused.line - placed.shown + 1;
    }
    this.reveal = false;
    this.offset = Math.max(0, Math.min(this.offset, last));
    return (this.card = { ...placed, held: this.held, focus: this.focus, offset: this.offset });
  }
  private item(trick: string): Item | null {
    return this.items.find(item => item.trick === trick) ?? null;
  }
  private pending(item: Item): boolean {
    const open = item.card.open;
    return open !== undefined && !this.dismissed.get(item.trick)?.includes(open);
  }
  private hovers(now: number): boolean {
    return this.hover !== null && now - this.hover.since >= hover_ms;
  }
  private choose(now: number): Item | null {
    const asking = this.asking === null ? null : this.item(this.asking),
      question = asking && this.pending(asking) ? asking : (this.items.find(item => this.pending(item)) ?? null);
    this.asking = question?.trick ?? null;
    if (this.hold_on) return this.item(this.hold_on.trick);
    if (this.hovers(now)) return this.item(this.hover!.trick);
    return question;
  }
  /** When a rested pointer opens a card, or Infinity. */
  due(): number {
    const hover = this.hover;
    if (!hover || this.held || this.card?.trick === hover.trick || this.hovers(this.now)) return Infinity;
    return hover.since + hover_ms;
  }
  symbolAt(x: number, y: number): Item | null {
    return this.items.find(item => item.anchor?.contains(x, y)) ?? null;
  }
  /** Whether the pointer is over the card or a symbol that has one. */
  move(x: number, y: number, now: number): boolean {
    this.pointer = { x, y };
    const symbol = this.symbolAt(x, y);
    if (this.closed !== symbol?.trick) this.closed = null;
    if (symbol) {
      if (this.closed === null && this.hover?.trick !== symbol.trick) this.hover = { trick: symbol.trick, since: now };
      return true;
    }
    const over = this.card?.rect.contains(x, y) ?? false;
    if (!over || this.card?.trick !== this.hover?.trick) this.hover = null;
    return over;
  }
  /** The pointer left the window. */
  leave(): void {
    this.pointer = null;
    this.hover = null;
    this.closed = null;
  }
  click(x: number, y: number, now: number): Click {
    this.run = null;
    if (this.window?.blocked) return null;
    const hit = this.card && trickCard.hit(this.card, x, y);
    if (hit) {
      switch (hit.kind) {
        case "close":
          this.dismiss(now);
          return { kind: "taken" };
        case "card":
          this.hold(null, now);
          return { kind: "taken" };
        case "button":
          if (now < this.settled) return { kind: "taken" };
          if (this.held) this.focus = hit.slot;
          return { kind: "press", action: hit.action };
      }
    }
    const symbol = this.symbolAt(x, y);
    if (symbol) {
      if (this.hold_on?.trick === symbol.trick) {
        this.dismiss(now);
        this.closed = symbol.trick;
      } else this.hold(symbol.trick, now);
      return { kind: "taken" };
    }
    if (!this.held) return null;
    this.dismiss(now);
    return { kind: "outside" };
  }
  wheel(x: number, y: number, by: number): boolean {
    if (!this.card?.rect.contains(x, y)) return false;
    this.offset += by;
    this.refresh(this.now);
    return true;
  }
  /** A key for the held card; the action to send when it presses a button. */
  key(key: Key, now: number): string | null {
    if (!this.held || !this.card) return null;
    if (key !== "press") this.run = null;
    if (key === "esc") {
      this.dismiss(now);
      return null;
    }
    const buttons = trickCard.buttons(this.card.layout),
      focused = buttons.find(button => button.slot === this.focus) ?? null;
    if (key === "press") {
      if (this.repeats(now) || now < this.settled || !focused) return null;
      const { offset, shown } = this.card;
      if (focused.line >= offset && focused.line < offset + shown) return focused.action;
      // Scrolled out of view: nobody answers what they can't see.
      this.reveal = true;
      this.refresh(now);
      return null;
    }
    const next = step(buttons, focused, key);
    if (next) {
      this.focus = next.slot;
      this.reveal = true;
      this.refresh(now);
    }
    return null;
  }
  private repeats(now: number): boolean {
    const last = this.run,
      repeating = !!last && now - last.at < (last.repeating ? repeat_ms : first_repeat_ms);
    this.run = { at: now, repeating };
    return repeating;
  }
  /** Whether a key typed after the card closed is still the Enter that
   * answered it, held down: the pane must not get it. */
  trails(key: Key | null, now: number): boolean {
    if (key === "press" && this.run && this.repeats(now)) return true;
    this.run = null;
    return false;
  }
  /** Gives the keys to a trick's card, or to the one that shows; `by_enter`
   * when an Enter did, which may still be down. */
  hold(trick: string | null, now: number, by_enter = false): boolean {
    trick ??= this.card?.trick ?? null;
    const item = trick === null ? null : this.item(trick);
    if (!item) return false;
    if (this.hold_on?.trick === trick) return true;
    const open = item.card.open;
    this.hold_on = { trick: item.trick, for_question: open !== undefined, open };
    this.hover = null;
    if (by_enter) this.run = { at: now, repeating: false };
    if (!this.refresh(now)) return false;
    this.focus = trickCard.buttons(this.card!.layout)[0]?.slot ?? null;
    this.reveal = true;
    this.refresh(now);
    return true;
  }
  /** Lets go of the keys, as when a menu opens or another card takes them. */
  release(): void {
    if (!this.hold_on && !this.hover) return;
    this.hold_on = null;
    this.hover = null;
    this.refresh(this.now);
  }
  private dismiss(now: number): void {
    const { card } = this;
    if (!card) return;
    const open = card.card.open;
    if (open !== undefined) {
      const values = (this.dismissed.get(card.trick) ?? []).filter(value => value !== open);
      this.dismissed.set(card.trick, [...values, open].slice(-max_dismissed));
    }
    this.hold_on = null;
    this.hover = null;
    // The pointer may still rest on the symbol.
    if (this.pointer) this.closed = this.symbolAt(this.pointer.x, this.pointer.y)?.trick ?? null;
    this.refresh(now);
  }
}

/** Where a key moves the focus: across rows to the nearest button, along a
 * row, or through all of them. */
function step(
  buttons: trickCard.Button[],
  from: trickCard.Button | null,
  key: Exclude<Key, "press" | "esc">,
): trickCard.Button | null {
  if (!buttons.length) return null;
  if (!from) return key === "backtab" ? buttons.at(-1)! : buttons[0];
  const at = buttons.indexOf(from);
  switch (key) {
    case "tab":
      return buttons[(at + 1) % buttons.length];
    case "backtab":
      return buttons[(at + buttons.length - 1) % buttons.length];
    case "left":
      return buttons.findLast(button => button.line === from.line && button.x < from.x) ?? null;
    case "right":
      return buttons.find(button => button.line === from.line && button.x > from.x) ?? null;
    case "up":
    case "down": {
      const line =
        key === "up"
          ? buttons.findLast(button => button.line < from.line)?.line
          : buttons.find(button => button.line > from.line)?.line;
      const center = (button: trickCard.Button) => button.x + button.w / 2;
      return buttons
        .filter(button => button.line === line)
        .reduce<trickCard.Button | null>(
          (best, button) =>
            best && Math.abs(center(best) - center(from)) <= Math.abs(center(button) - center(from)) ? best : button,
          null,
        );
    }
  }
}
