//! The resize menu, and the context menus on tabs, workspaces, panes,
//! agents, worktree groups and machines. Mirrors commands.zig.
import * as i18n from "./i18n";
import * as dropdown from "./dropdown";
import * as palette from "./palette";
import { Style, keycap } from "./palette";
import type { Direction } from "./layout";
import type { ResumeEntry } from "./protocol";
import { Writer, displayWidth, clipped, sat, shortPath } from "./text";

/** A resize menu row: the key it shows and the resize a click performs. */
export interface Entry {
  key: string;
  label: string;
  direction: Direction;
  needs_pane: boolean;
}
const resizeEntries = (): Entry[] => [
  { key: "h", label: i18n.t`Resize left`, direction: "left", needs_pane: true },
  { key: "j", label: i18n.t`Resize down`, direction: "down", needs_pane: true },
  { key: "k", label: i18n.t`Resize up`, direction: "up", needs_pane: true },
  { key: "l", label: i18n.t`Resize right`, direction: "right", needs_pane: true },
];
export type Hit =
  { tag: "none" } | { tag: "close" } | { tag: "previous" } | { tag: "next" } | { tag: "command"; command: Entry };

export type Item =
  | "new"
  | "rename"
  | "clear-name"
  | "swap"
  | "split-right"
  | "split-down"
  | "zoom"
  | "break"
  | "fork"
  | "resume-as"
  | "copy-details"
  | "copy-path"
  | "mark-unread"
  | "star"
  | "unstar"
  | "cancel"
  | "review"
  | "open-folder"
  | "change-folder"
  | "close"
  | "fold"
  | "forward-port"
  | "close-all"
  | "archive"
  | "unarchive"
  | "remove";
/** A `rule` sets the row apart below a line, and the highlight never starts on it. */
export interface Row {
  item: Item;
  key: string;
  label: string;
  rule: boolean;
}
const row = (item: Item, key: string, label: string, extra: Partial<Row> = {}): Row => ({
  item,
  key,
  label,
  rule: false,
  ...extra,
});
const actions = () => [
  row("new", "n", i18n.t`New tab`),
  row("rename", "r", i18n.t`Rename`),
  row("close", "x", i18n.t`Close`),
];
/** Naming, layout, then moves; Swap joins the moves only on a pane other than the focused one.
 * "Resume as…" starts hidden; it shows for a pane that lists no agent, such as one kept after its agent failed. */
const pane_actions = (swap: boolean) => [
  row("rename", "r", i18n.t`Rename pane`),
  row("clear-name", "c", i18n.t`Clear pane name`),
  row("split-right", "v", i18n.t`Split right`, { rule: true }),
  row("split-down", "d", i18n.t`Split down`),
  row("zoom", "z", i18n.t`Zoom / unzoom`),
  ...(swap ? [row("swap", "s", i18n.t`Swap with focused pane`, { rule: true })] : []),
  row("break", "!", i18n.t`Move to new tab`, { rule: !swap }),
  row("resume-as", "a", i18n.t`Resume as…`, { rule: true }),
  row("close", "x", i18n.t`Close pane`, { rule: true }),
];
const agent_actions = () => [
  row("review", "e", i18n.t`Review changes`),
  row("copy-details", "c", i18n.t`Copy details`),
  row("mark-unread", "u", i18n.t`Mark as unread`, { rule: true }),
  row("star", "s", i18n.t`Star`),
  row("rename", "r", i18n.t`Rename`, { rule: true }),
  row("fork", "f", i18n.t`Fork`),
  row("resume-as", "a", i18n.t`Resume as…`),
  row("close", "x", i18n.t`Close`, { rule: true }),
];
let border: string;
palette.derived(() => {
  border = new Style({ fg: "line", bg: "surface" }).sgr();
});

/** A row's second line: colored runs, or placeholder bars until they arrive. */
export interface Detail {
  runs: dropdown.Run[] | null;
  /** When the runs arrived, so they fade in; 0 shows them at once. */
  since: number;
  /** The runs replaced the placeholder, whose bars fade out under them. */
  placeholder: boolean;
}
export const fade_ms = 160;
/** The placeholder's bars and the gaps between them, shaped like "N files  +a −d". */
const bars = [6, 2, 2, 1, 2];
const bars_width = bars.reduce((s, n) => s + n, 0);
function inBar(col: number): boolean {
  for (let i = 0, at = 0; i < bars.length; at += bars[i], i++) if (col < at + bars[i]) return i % 2 === 0;
  return false;
}
function detailWidth(d: Detail): number {
  return d.runs ? d.runs.reduce((s, [part]) => s + displayWidth(part), 0) : bars_width;
}
/** Rows whose detail is a path, shortened to fit the menu. */
const pathItem = (item: Item) => item === "copy-path" || item === "change-folder";
/** The widest a workspace's folder widens its menu. */
const folder_width = 40;

// Herdr's tab context menu: these actions apply to the clicked tab, not the
// currently focused tab. Keep its identity even while tabs move or disappear.
export class TabMenu {
  selection: { confirm: boolean } | null = null;
  tab = 0;
  anchor_x = 0;
  anchor_y = 0;
  workspace = false;
  pane = false;
  /** An agent row's menu; `tab` is the agent's pane. */
  agent = false;
  headless = false;
  /** A machine header's menu; `tab` is the machine's id, and `folded` whether its group is. */
  machine = false;
  /** Whether the machine supports port forwarding, offering "Forward port". */
  forward_port = false;
  /** Whether the agent, or every selected agent, is starred. */
  starred = false;
  archived = false;
  /** A worktree group's checkout path; `tab` is its workspace, `title` its
   * heading, and `folded` whether the group is folded, or null for a
   * section's subhead, which has nothing to fold. */
  worktree: string | null = null;
  title = "";
  folded: boolean | null = false;
  source: number | null = null;
  highlighted = 0;
  /** Rows shown crossed out, which neither keys nor clicks run. */
  off = new Set<Item>();
  /** Rows left out, such as Review changes with nothing to read. */
  hidden = new Set<Item>();
  /** A second line under a row, such as what Review changes would show. */
  details = new Map<Item, Detail>();
  /** The launcher entries an agent's "Resume as…" offers, as the daemon listed them. */
  resume_entries: ResumeEntry[] = [];
  constructor(fields: Partial<TabMenu> & { tab: number; anchor_x: number }) {
    Object.assign(this, fields);
    if (this.pane && !this.resume_entries.length) this.hidden.add("resume-as");
  }
  /** Takes the entries "Resume as…" offers; a pane's menu shows the row only
   * with some, its highlight staying on the row it was on. */
  offer(entries: ResumeEntry[]): void {
    this.resume_entries = entries;
    if (this.pane) this.setHidden("resume-as", !entries.length);
  }
  /** Shows `runs` as `item`'s second line, or placeholder bars while they're null.
   * Runs that replace the bars, or different runs, fade in from `now`. */
  setDetail(item: Item, runs: dropdown.Run[] | null, now = Date.now()): void {
    const old = this.details.get(item);
    if (!old) this.details.set(item, { runs, since: 0, placeholder: false });
    else if (runs !== null && !(old.runs && dropdown.sameRuns(old.runs, runs)))
      this.details.set(item, { runs, since: now, placeholder: old.runs === null });
  }
  /** The rows shown, without hidden ones or a rule above the first. */
  entries(): Row[] {
    const shown = this.rows().filter(entry => !this.hidden.has(entry.item));
    if (shown[0]?.rule) shown[0] = { ...shown[0], rule: false };
    return shown;
  }
  private rows(): Row[] {
    if (this.selection) {
      if (this.selection.confirm)
        return [row("cancel", "n", i18n.t`Cancel`), row("close", "y", i18n.t`Close`, { rule: true })];
      return [
        row(this.starred ? "unstar" : "star", "s", this.starred ? i18n.t`Unstar` : i18n.t`Star`),
        row("mark-unread", "u", i18n.t`Mark as unread`),
        row("close", "x", i18n.t`Close`, { rule: true }),
      ];
    }
    const title = this.title;
    if (this.machine)
      return [
        row("fold", "f", this.folded ? i18n.t`Unfold` : i18n.t`Fold`),
        ...(this.forward_port ? [row("forward-port", "p", i18n.t`Forward port`)] : []),
        row("remove", "x", i18n.t`Remove machine`, { rule: true }),
      ];
    if (this.agent || this.headless)
      return agent_actions()
        .filter(entry => !this.headless || entry.item === "star")
        .map(entry => (entry.item === "star" && this.starred ? { ...entry, label: i18n.t`Unstar` } : entry));
    if (this.worktree !== null)
      return [
        row("review", "e", i18n.t`Review changes`),
        row("open-folder", "o", i18n.t`Open folder`, { rule: true }),
        row("copy-path", "c", i18n.t`Copy full path`),
        ...(this.folded === null
          ? []
          : [row("fold", "f", this.folded ? i18n.t`Unfold` : i18n.t`Fold`, { rule: true })]),
        row("close-all", "x", i18n.t`Close all agents for ${title}`, { rule: true }),
      ];
    if (this.pane) return pane_actions(this.source !== null);
    return this.workspace
      ? [
          actions()[1],
          row("change-folder", "f", i18n.t`Change folder`),
          this.archived
            ? row("unarchive", "a", i18n.t`Unarchive workspace`)
            : row("archive", "a", i18n.t`Archive workspace`),
          { ...actions()[2], rule: true },
        ]
      : actions();
  }
  /** Leaves `item` out or shows it, keeping the highlight on the row it was on. */
  setHidden(item: Item, hidden: boolean): void {
    if (this.hidden.has(item) === hidden) return;
    const was = this.entries()[this.highlighted]?.item;
    if (hidden) this.hidden.add(item);
    else this.hidden.delete(item);
    const at = this.entries().findIndex(entry => entry.item === was);
    if (at >= 0) this.highlighted = at;
    else this.highlightFirst();
  }
  /** The row a key picks. Keys are the menu's own, lowercase, and Shift picks the same row. */
  itemFor(key: number): Item | null {
    const lower = String.fromCharCode(key >= 65 && key <= 90 ? key + 32 : key);
    for (const entry of this.entries()) if (entry.key === lower) return this.off.has(entry.item) ? null : entry.item;
    return null;
  }
  /** The highlighted row's item, unless it is crossed out. */
  highlightedItem(): Item | null {
    const item = this.entries()[this.highlighted].item;
    return this.off.has(item) ? null : item;
  }
  /** Highlights the first row that runs above any rule, so Enter right
   * after opening never closes anything. With none, nothing is highlighted. */
  highlightFirst(): void {
    this.highlighted = 0;
    this.entries().some((entry, index) => {
      if (!entry.rule && !this.off.has(entry.item)) {
        this.highlighted = index;
        return true;
      }
      return false;
    });
  }
  /** Screen lines the rows take: one each, one per rule, and one per detail. */
  lines(): number {
    const entries = this.entries();
    return entries.length + entries.filter(entry => entry.rule || this.details.has(entry.item)).length;
  }
  labelWidth(): number {
    let widest = 0;
    for (const entry of this.entries()) {
      widest = Math.max(widest, displayWidth(entry.label));
      const detail = this.details.get(entry.item);
      if (detail)
        widest = Math.max(
          widest,
          entry.item === "change-folder" ? Math.min(detailWidth(detail), folder_width) : detailWidth(detail),
        );
    }
    return widest;
  }
  bounds(width: number, height: number): { x: number; y: number; width: number; padding: number } {
    // Borders, a gutter each side, and a keycap with its space.
    const w = Math.min(width, Math.max(20, this.labelWidth() + 10));
    return {
      x: Math.min(this.anchor_x, width - w),
      y: Math.min(this.anchor_y, sat(height, this.lines() + 2)),
      width: w,
      padding: height >= this.lines() + 2 ? 1 : 0,
    };
  }
  /** The row under `x`, `y`; null on a rule or outside the rows. */
  hit(width: number, height: number, x: number, y: number): number | null {
    const b = this.bounds(width, height);
    if (x < b.x + 1 || x >= b.x + b.width - 1) return null;
    let line = b.y + b.padding;
    const entries = this.entries();
    for (let index = 0; index < entries.length; index++) {
      if (entries[index].rule) line += 1;
      const tall = this.details.has(entries[index].item) ? 2 : 1;
      if (y >= line && y < line + tall) return index;
      line += tall;
    }
    return null;
  }
  /** Moves the highlight to the next row that runs, past crossed-out ones. */
  move(next: boolean): void {
    const len = this.entries().length;
    for (let i = 0; i < len; i++) {
      this.highlighted = next ? (this.highlighted + 1) % len : (this.highlighted + len - 1) % len;
      if (!this.off.has(this.entries()[this.highlighted].item)) return;
    }
  }
  /** Drawn like the launcher: a rounded box on `surface`, `›` on the
   * highlighted row, and each row's key as a cap before its label. */
  draw(w: Writer, width: number, height: number, now = Date.now()): void {
    const b = this.bounds(width, height);
    if (b.width < 4) return;
    const inner = b.width - 2;
    if (b.padding > 0) {
      for (const r of [0, this.lines() + 1]) {
        w.write(`\x1b[${b.y + r + 1};${b.x + 1}H${border}${r === 0 ? "╭" : "╰"}`);
        w.write("─".repeat(inner));
        w.write(r === 0 ? "╮" : "╯");
      }
    }
    // A narrow menu gives up its keycaps before labels.
    const keys = b.width >= 16;
    const gutter = keys ? 2 : 1;
    let line = b.y + b.padding + 1;
    this.entries().forEach((entry, index) => {
      if (entry.rule) {
        w.write(`\x1b[${line};${b.x + 1}H${border}│`);
        w.splat(" ", gutter);
        w.write("─".repeat(sat(inner, 2 * gutter)));
        w.splat(" ", gutter);
        w.write("│");
        line += 1;
      }
      const off = this.off.has(entry.item);
      const highlighted = !off && index === this.highlighted;
      const row_style = highlighted
        ? new Style({ fg: "strong", bg: "selected" }).sgr()
        : new Style({ fg: "text", bg: "surface" }).sgr();
      const dim = new Style({ fg: "faint", bg: "surface" }).sgr();
      w.write(`\x1b[${line};${b.x + 1}H${border}│${row_style}`);
      w.splat(" ", inner);
      w.write(`\x1b[${line};${b.x + b.width}H${border}│\x1b[${line};${b.x + 2}H${row_style}`);
      line += 1;
      let used = gutter;
      w.write(!keys ? " " : highlighted ? "› " : "  ");
      if (keys) {
        // A row that cannot run shows its key flat, like its label.
        w.write(`${off ? dim : keycap} ${entry.key} ${row_style} `);
        used += 4;
      }
      const label = clipped(entry.label, sat(inner, used));
      if (off) w.write(new Style({ fg: "faint", bg: "surface", strike: true }).sgr());
      w.write(label);
      const detail = this.details.get(entry.item);
      if (detail) {
        // The second line sits under the label, on the row's own background.
        w.write(`\x1b[${line};${b.x + 1}H${border}│${row_style}`);
        w.splat(" ", inner);
        w.write(`\x1b[${line};${b.x + b.width}H${border}│\x1b[${line};${b.x + 2 + used}H${row_style}`);
        const room = sat(inner, used + 1);
        const shown: Detail =
          pathItem(entry.item) && detail.runs
            ? { ...detail, runs: [[shortPath(detail.runs.map(([part]) => part).join(""), room), "faint"]] }
            : detail;
        drawDetail(w, shown, room, highlighted ? "selected" : "surface", off, now);
        line += 1;
      }
    });
    w.write("\x1b[0m\x1b[?25l");
  }
}
/** A detail line, `room` cells at most, on the row's background: its runs
 * fading in, with the placeholder's bars fading out under them, or the bars alone. */
function drawDetail(w: Writer, d: Detail, room: number, row: "selected" | "surface", off: boolean, now: number) {
  const bg = palette.colors[row];
  const t = d.since === 0 ? 1 : Math.min(1, Math.max(0, (now - d.since) / fade_ms));
  const shown = 100 * (1 - (1 - t) * (1 - t));
  const barred = d.runs === null || (d.placeholder && t < 1);
  const bar = palette.mix(bg, palette.colors.faint, d.runs === null ? 30 : 30 - (30 * shown) / 100);
  const cells: { ch: string; fg: palette.Rgb }[] = [];
  for (const [part, token] of d.runs ?? []) {
    // Faint is too dim on the highlighted row's background.
    const color = palette.colors[off ? "faint" : token === "faint" && row === "selected" ? "muted" : token];
    for (const ch of part) cells.push({ ch, fg: palette.mix(bg, color, shown) });
  }
  for (let i = 0, col = 0; col < room && (i < cells.length || (barred && col < bars_width)); i++) {
    const cell = cells[i];
    const ch = cell?.ch ?? " ";
    const width = displayWidth(ch);
    if (col + width > room) break;
    w.write(palette.bgRgb(barred && inBar(col) ? bar : bg) + (cell ? palette.fgRgb(cell.fg) : "") + ch);
    col += width;
  }
}
/** Key and label styles for a resize-menu row: a keycap when the row can run,
 * and the label on the row's background. */
function rowColors(enabled: boolean, selected: boolean): { key: string; label: string } {
  if (!enabled) return { key: palette.fg("faint"), label: palette.fg("faint") };
  return {
    key: keycap,
    label: selected
      ? new Style({ fg: "strong", bg: "selected" }).sgr()
      : new Style({ fg: "strong", bg: "surface" }).sgr(),
  };
}
export class ResizeView {
  x = 0;
  y = 0;
  width = 0;
  rows = 0;
  columns = 1;
  page = 0;
  pages = 1;
  has_pane = false;
  /** A key code, as Zig's `?u8`. */
  highlighted: string | null = null;
  static init(width: number, height: number, page: number, has_pane: boolean): ResizeView {
    const v = new ResizeView();
    const w = Math.min(width, 34);
    const count = resizeEntries().length;
    const rows = Math.max(1, Math.min(count, sat(height, 3)));
    const pages = Math.floor((count + rows - 1) / rows);
    v.x = Math.floor((width - w) / 2);
    v.y = Math.floor(sat(height, rows + 3) / 2);
    v.width = w;
    v.rows = rows;
    v.columns = 1;
    v.page = Math.min(page, pages - 1);
    v.pages = pages;
    v.has_pane = has_pane;
    return v;
  }
  items(): Entry[] {
    const size = this.rows * this.columns;
    const start = this.page * size;
    return resizeEntries().slice(start, Math.min(resizeEntries().length, start + size));
  }
  hit(x: number, y: number): Hit {
    const v = this;
    if (x < v.x || x >= v.x + v.width || y < v.y || y >= v.y + v.rows + 3) return { tag: "close" };
    if (y === v.y) return x >= sat(v.x + v.width, 3) ? { tag: "close" } : { tag: "none" };
    if (y === v.y + v.rows + 2) {
      if (v.pages > 1) return x < v.x + Math.floor(v.width / 2) ? { tag: "previous" } : { tag: "next" };
      return { tag: "close" };
    }
    if (y < v.y + 2) return { tag: "none" };
    const col = Math.min(v.columns - 1, Math.floor((x - v.x) / Math.floor(v.width / v.columns)));
    const index = col * v.rows + y - v.y - 2;
    const list = v.items();
    if (index >= list.length || (list[index].needs_pane && !v.has_pane)) return { tag: "none" };
    return { tag: "command", command: list[index] };
  }
  draw(w: Writer): void {
    const v = this;
    for (let r = 0; r < v.rows + 3; r++) {
      w.write(`\x1b[${v.y + r + 1};${v.x + 1}H` + new Style({ bg: "surface" }).sgr());
      w.splat(" ", v.width);
    }
    v.line(w, 0, i18n.t` Resize panes`, true);
    w.write(`\x1b[${v.y + 1};${v.x + v.width - 1}H` + palette.fg("muted") + " x");
    v.line(w, 1, i18n.t` Shortcut or click`, false);
    const col_width = Math.floor(v.width / v.columns);
    v.items().forEach((entry, index) => {
      const r = index % v.rows;
      const col = Math.floor(index / v.rows);
      const enabled = !entry.needs_pane || v.has_pane;
      const selected = enabled && v.highlighted === entry.key;
      w.write(
        `\x1b[${v.y + r + 3};${v.x + col * col_width + 1}H${selected ? palette.bg("selected") : palette.bg("surface")}`,
      );
      w.splat(" ", col_width);
      const rc = rowColors(enabled, selected);
      w.write(
        `\x1b[${v.y + r + 3};${v.x + col * col_width + 1}H${rc.key} ${entry.key === "\t" ? "⇥" : entry.key} ${rc.label} `,
      );
      w.write(clipped(entry.label, sat(col_width, 5)));
    });
    w.write(palette.bg("surface"));
    if (v.pages > 1) {
      const previous = ` < ${v.page + 1}/${v.pages}`;
      v.line(w, v.rows + 2, previous.slice(0, Math.min(previous.length, Math.floor(v.width / 2))), false);
      const next = i18n.t`Next >`;
      const next_label = clipped(next, Math.floor(v.width / 2));
      const next_len = displayWidth(next_label);
      w.write(`\x1b[${v.y + v.rows + 3};${v.x + v.width - next_len + 1}H${next_label}`);
    } else v.line(w, v.rows + 2, i18n.t` Esc done`, false);
    w.write("\x1b[0m\x1b[?25l");
  }
  private line(w: Writer, r: number, text: string, bold: boolean): void {
    w.write(
      `\x1b[${this.y + r + 1};${this.x + 1}H${bold ? "\x1b[1m" + palette.fg("strong") : "\x1b[22m" + palette.fg("muted")}`,
    );
    w.write(clipped(text, this.width));
  }
}
