//! The "Resume as…" list: the launcher entries that can continue an agent's
//! conversation, opened in place of the agent's menu.
import * as i18n from "./i18n";
import * as dropdown from "./dropdown";
import { Rect } from "./layout";
import type { ResumeEntry } from "./protocol";
import { clamp, displayWidth, ellipsis, type Writer } from "./text";

export class Menu {
  cursor = 0;
  /** The first entry shown while there are more than the screen's rows. */
  first = 0;
  constructor(
    /** The agent's pane. */
    public target: number,
    /** In the daemon's order, which is the launcher's. */
    public entries: ResumeEntry[],
    public anchor_x: number,
    public anchor_y: number,
  ) {}
  /** A row per entry: its name, then its account and model, and YOLO when
   * set; in a box `w` wide, the account and model shorten to keep YOLO. */
  choices(w = Infinity): dropdown.Choice[] {
    return this.entries.map((entry, index) => {
      const runs = note(entry, noteRoom(w, entry.name));
      return {
        text: entry.name,
        note: runs.map(([part]) => part).join(""),
        runs,
        hovered: index === this.cursor,
        current: false,
      };
    });
  }
  /** Where the agent's menu was, moved back onto the screen; a list taller
   * than the screen scrolls. */
  bounds(width: number, height: number): Rect {
    // One cell past `dropdown.width`, which clips a note that outgrows a short name by one.
    const w = Math.min(width, dropdown.width(this.choices()) + 1),
      h = Math.min(height, this.entries.length + 2);
    return new Rect(
      Math.max(0, Math.min(this.anchor_x, width - w)),
      Math.max(0, Math.min(this.anchor_y, height - h)),
      w,
      h,
    );
  }
  draw(w: Writer, width: number, height: number): void {
    const b = this.bounds(width, height);
    if (b.w < 8 || b.h < 3) return;
    const first = this.scroll(b.h - 2);
    dropdown.draw(w, b, this.choices(b.w).slice(first, first + b.h - 2));
  }
  /** The entry under `x`, `y`; null on the border or outside. */
  hit(width: number, height: number, x: number, y: number): number | null {
    const b = this.bounds(width, height),
      first = this.scroll(b.h - 2),
      index = dropdown.hit(b, Math.min(b.h - 2, this.entries.length - first), x, y);
    return index === null ? null : first + index;
  }
  move(next: boolean): void {
    const len = this.entries.length;
    if (len) this.cursor = next ? (this.cursor + 1) % len : (this.cursor + len - 1) % len;
  }
  chosen(): ResumeEntry | null {
    return this.entries[this.cursor] ?? null;
  }
  /** The first entry of `rows` shown, moved just enough to show the cursor's. */
  private scroll(rows: number): number {
    const shown = clamp(this.first, this.cursor - rows + 1, this.cursor);
    this.first = clamp(shown, 0, Math.max(0, this.entries.length - rows));
    return this.first;
  }
}

/** The cells `dropdown.row` leaves for the note of a choice named `text` in a box `w` wide. */
function noteRoom(w: number, text: string): number {
  const room = Math.max(0, w - 8);
  return Math.max(0, room - Math.min(displayWidth(text), Math.ceil(room / 2)) - 2);
}
/** "account · model", Auto for no model, then a warm YOLO: the list's only
 * warning, so the account and model shorten to `room` before it does. */
function note(entry: ResumeEntry, room: number): dropdown.Run[] {
  const text = [entry.account, entry.model || i18n.t`Auto`].filter(Boolean).join(" · ");
  if (!entry.yolo) return [[text, "faint"]];
  const left = room - displayWidth(" · YOLO");
  if (left < 1) return [["YOLO", "warm"]];
  return [
    [ellipsis(text, left), "faint"],
    [" · ", "faint"],
    ["YOLO", "warm"],
  ];
}
