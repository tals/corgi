import * as i18n from "./i18n";
import * as viewerRef from "./viewer_ref";
import type { Cell } from "./fork_hero";
import type { Image } from "./host_images";
import type { Link as TerminalLink } from "./pane/hyperlinks";
import { Rect } from "./layout";
import * as palette from "./palette";
import { Writer, displayWidth } from "./text";
export interface Source {
  updateRender(): void;
  hyperlinks(): TerminalLink[];
}
export interface Link {
  source: Source;
  id: bigint;
  uri: string;
  /** A file path or a reference found in plain text (see `file_ref.ts` and `pane_ref.ts`). */
  path?: boolean;
  x: number;
  y: number;
}
/** A link in a terminal drawn inside `rect`, at screen coordinates (`x`, `y`). */
export function at(source: Source, rect: Rect, x: number, y: number): Link | null {
  if (!rect.contains(x, y)) return null;
  source.updateRender();
  const link = source
    .hyperlinks()
    .find(link => link.row === y - rect.y && link.start <= x - rect.x && x - rect.x < link.end);
  return link ? { source, id: link.id, uri: link.uri, path: link.path === true, x, y } : null;
}
export function sameLink(a: Link | null | undefined, b: Link | null | undefined): boolean {
  return a?.source === b?.source && a?.id === b?.id && a?.uri === b?.uri;
}
/** A picture of a linked image, `width` by `height` pixels on a host whose
 * cells measure `cell`. One shrunk to fit the screen keeps the picture it
 * shrinks as `of`, and covers whole cells. */
export interface Thumbnail {
  width: number;
  height: number;
  cell: Cell;
  of?: Thumbnail;
  /** Its picture, once loaded. */
  image?: Image;
}
/** What the card's Open row opens on this computer's desktop. */
export interface OpenTarget {
  path: string;
  kind: "image" | "file";
}
export interface Card {
  link: Link;
  /** The link is a reference to a pane or conversation, copied as written. */
  reference?: boolean;
  /** A click on the reference asked to go on with its closed conversation:
   * the card has a Resume row. */
  resume?: boolean;
  copied: boolean;
  thumbnail: Thumbnail | null;
  /** The image or remote binary file the card opens on this computer's desktop. */
  open?: OpenTarget;
  /** The card has room for its Open row; the picture and key still open it. */
  open_row?: boolean;
  /** The remote binary file the card downloads to this computer. */
  download?: string;
  /** The card has room for its Download row; the key still downloads it. */
  download_row?: boolean;
  /** The card takes no keys, and shows no keycaps, where typing goes to
   * sign-in, setup or the review panel. */
  keyless?: boolean;
  /** The row the arrow keys chose, which Enter acts on. */
  selected?: Button;
}
export type Button = "copy" | "resume" | "open" | "download";
/** The keys a shown card takes, as its keycaps show them. */
export const keys: Record<Button, string> = { copy: "c", resume: "r", open: "o", download: "d" };
/** The row an unmodified key acts as on a shown card, or null. */
export function keyButton(codepoint: number): Button | null {
  const key = String.fromCodePoint(codepoint);
  return (Object.keys(keys) as Button[]).find(button => keys[button] === key) ?? null;
}
/** The rows the arrow keys move between, top first. */
export function rows(card: Card): Button[] {
  const out: Button[] = ["copy"];
  if (card.resume) out.push("resume");
  if (card.open_row) out.push("open");
  if (card.download_row) out.push("download");
  return out;
}
/** The path a file:// link names, which the card copies instead of the URL. */
export function filePath(uri: string): string | null {
  if (!/^file:/i.test(uri)) return null;
  try {
    return decodeURIComponent(new URL(uri).pathname);
  } catch {
    return null;
  }
}
/** The cells a thumbnail covers. */
export function thumbnailCells(t: Thumbnail): { cols: number; rows: number } {
  return { cols: Math.ceil(t.width / t.cell.width), rows: Math.ceil(t.height / t.cell.height) };
}
export interface Target {
  link?: Link;
  /** The link names a file on this machine, which a peek shows. */
  file?: boolean;
  /** A file:// link whose check on its machine is still in flight. */
  pending_file?: boolean;
  /** A click on the link, a closed conversation's reference, offers to resume it. */
  offer?: boolean;
  resource?: viewerRef.Workspace | null;
  git?: viewerRef.Workspace | null;
  worktree?: viewerRef.Workspace | null;
  usage?: boolean;
  conversation?: number;
  /** The agent a sidebar row or `link`, a reference, leads to, whose card opens. */
  agent?: viewerRef.Agent | null;
}
function same(a: Target, b: Target) {
  return (
    sameLink(a.link, b.link) &&
    // A link found to name a file turns from a copy card into a peek.
    (a.file ?? false) === (b.file ?? false) &&
    (a.resource ?? null) === (b.resource ?? null) &&
    (a.git ?? null) === (b.git ?? null) &&
    (a.worktree ?? null) === (b.worktree ?? null) &&
    (a.usage ?? false) === (b.usage ?? false) &&
    (a.conversation ?? 0) === (b.conversation ?? 0) &&
    (a.agent ?? null) === (b.agent ?? null)
  );
}
/** Cap on the extra hover wait while a file:// link's machine check is in flight. */
export const max_pending_latency_ms = 5_000;
/** How long the pointer rests on a target before its card opens; a file's
 * peek waits as a link's card does, an agent's card waits longer wherever it
 * opens, and a file:// link still waiting on its machine's check counts past
 * `latency`. */
function delay(target: Target | null, latency = 0): number {
  const base = target?.agent == null && (target?.resource != null || target?.link != null) ? 150 : 500;
  return target?.pending_file ? base + Math.min(max_pending_latency_ms, Math.max(0, latency)) : base;
}
/** The keycap column, which a ✓ takes once the link is copied. */
const cap = 3;
export interface GeometryOptions {
  open?: "image" | "file" | false;
  download?: boolean;
  reference?: boolean;
  resume?: boolean;
}
function normalizeOptions(opts: GeometryOptions | boolean): Required<GeometryOptions> {
  return typeof opts === "boolean"
    ? { open: opts ? "image" : false, download: false, reference: false, resume: false }
    : {
        open: opts.open ?? false,
        download: !!opts.download,
        reference: !!opts.reference,
        resume: !!opts.resume,
      };
}
/** The card under or over the link at `anchor`: its action rows, then
 * `thumbnail` under a rule. A thumbnail that fits neither below nor above
 * the link gets null, and the card goes without it. */
export function geometry(
  width: number,
  height: number,
  anchor: { x: number; y: number },
  thumbnail: Thumbnail | null = null,
  opts: GeometryOptions | boolean = false,
): Rect | null {
  const { open, download, reference, resume } = normalizeOptions(opts);
  const extra = Number(!!open) + Number(download) + Number(resume);
  const cells = thumbnail ? thumbnailCells(thumbnail) : { cols: 0, rows: 0 };
  const labels = [
    i18n.t`Copied`,
    i18n.t`Copy path`,
    i18n.t`Copy link`,
    ...(reference ? [i18n.t`Copy reference`] : []),
    ...(resume ? [resumeLabel()] : []),
    ...(open ? [openLabel(open)] : []),
    ...(download ? [downloadLabel()] : []),
  ];
  const w = Math.max(17, 4 + cap + Math.max(...labels.map(displayWidth)) + 1, cells.cols + 2),
    h = 3 + extra + (thumbnail ? cells.rows + 1 : 0);
  if (width < w || height < h + 1) return null;
  const below = anchor.y + h < height;
  if ((thumbnail || extra > 0) && !below && anchor.y < h) return null;
  return new Rect(Math.max(0, Math.min(anchor.x, width - w)), below ? anchor.y + 1 : Math.max(0, anchor.y - h), w, h);
}
export function cardGeometry(width: number, height: number, card: Card): Rect | null {
  return geometry(width, height, card.link, card.thumbnail, {
    open: card.open_row ? (card.open?.kind ?? "image") : false,
    download: !!card.download_row,
    reference: card.reference,
    resume: card.resume,
  });
}
/** `t`, shrunk if it must be for its card to fit beside `anchor` on a
 * `width` by `height` screen; null when even a small one wouldn't. */
export function fit(
  width: number,
  height: number,
  anchor: { x: number; y: number },
  t: Thumbnail,
  opts: GeometryOptions | boolean = false,
): Thumbnail | null {
  if (geometry(width, height, anchor, t, opts)) return t;
  const { open, download } = normalizeOptions(opts);
  const extra = Number(!!open) + Number(download);
  // The card adds a border, its action rows and a rule to the picture's rows.
  const space = { cols: width - 2, rows: Math.max(height - anchor.y - 5, anchor.y - 4) - extra };
  const scale = Math.min((space.cols * t.cell.width) / t.width, (space.rows * t.cell.height) / t.height),
    cols = Math.min(space.cols, Math.max(1, Math.round((t.width * scale) / t.cell.width))),
    rows = Math.min(space.rows, Math.max(1, Math.round((t.height * scale) / t.cell.height)));
  if (rows < 3) return null;
  const shrunk = { width: cols * t.cell.width, height: rows * t.cell.height, cell: t.cell, of: t };
  return geometry(width, height, anchor, shrunk, opts) ? shrunk : null;
}
export function copyAt(rect: Rect, x: number, y: number): boolean {
  return y === rect.y + 1 && x > rect.x && x < rect.x + rect.w - 1;
}
/** The row or picture at (`x`, `y`) that acts: Copy, Resume, Open (on its row
 * or the picture of an image that opens here), or Download. */
export function buttonAt(rect: Rect, card: Card, x: number, y: number): Button | null {
  if (x <= rect.x || x >= rect.x + rect.w - 1) return null;
  const list = rows(card);
  const index = y - rect.y - 1;
  if (index >= 0 && index < list.length) return list[index];
  if (!card.open) return null;
  const rule = rect.y + 1 + list.length;
  return card.thumbnail && y > rule && y < rect.y + rect.h - 1 ? "open" : null;
}
function openLabel(kind: "image" | "file"): string {
  return kind === "image" ? i18n.t`Open image` : i18n.t`Open`;
}
function downloadLabel(): string {
  return i18n.t`Download`;
}
function resumeLabel(): string {
  return i18n.t`Resume`;
}
export function draw(w: Writer, rect: Rect, card: Card, hovered: Button | null): void {
  const border = new palette.Style({ fg: "line", bg: "surface" }).sgr();
  const rule = "─".repeat(rect.w - 2);
  const label = card.copied
    ? i18n.t`Copied`
    : card.reference
      ? i18n.t`Copy reference`
      : card.link.path || filePath(card.link.uri) !== null
        ? i18n.t`Copy path`
        : i18n.t`Copy link`;
  w.write(border + `\x1b[${rect.y + 1};${rect.x + 1}H┌${rule}┐`);
  // Each row's key as a keycap, as menus show theirs; a ✓ once copied.
  const button = (y: number, label: string, name: Button) => {
    const style = new palette.Style({ fg: "strong", bg: hovered === name ? "selected" : "surface" }).sgr();
    w.write(`\x1b[${y + 1};${rect.x + 1}H│${style} `);
    if (name === "copy" && card.copied) w.write(" ✓ ");
    else if (card.keyless) w.splat(" ", cap);
    else w.write(palette.keycap + ` ${keys[name]} ` + style);
    w.write(" " + label);
    w.splat(" ", rect.w - 4 - cap - displayWidth(label));
    w.write(border + "│");
  };
  const list = rows(card);
  const labels: Record<Button, string> = {
    copy: label,
    resume: resumeLabel(),
    open: openLabel(card.open?.kind ?? "image"),
    download: downloadLabel(),
  };
  for (let i = 0; i < list.length; i++) button(rect.y + 1 + i, labels[list[i]], list[i]);
  if (card.thumbnail) {
    const top = rect.y + 1 + list.length;
    w.write(`\x1b[${top + 1};${rect.x + 1}H├${rule}┤`);
    // The thumbnail draws over these rows.
    for (let y = top + 1; y < rect.y + rect.h - 1; y++)
      w.write(`\x1b[${y + 1};${rect.x + 1}H│${" ".repeat(rect.w - 2)}│`);
  }
  w.write(`\x1b[${rect.y + rect.h};${rect.x + 1}H└${rule}┘\x1b[0m`);
}
export class State {
  suppressed = true;
  target: Target | null = null;
  since = 0;
  shown = false;
  copied_until = 0;
  /** The row the arrow keys chose, kept while the pointer stays at (`x`, `y`). */
  chosen: { button: Button; x: number; y: number } | null = null;
  cancel() {
    this.suppressed = true;
    this.target = null;
    this.shown = false;
    this.copied_until = 0;
    this.chosen = null;
  }
  move() {
    this.suppressed = false;
    this.target = null;
    this.shown = false;
    this.copied_until = 0;
    this.chosen = null;
  }
  /** Shows the card of `link`, just clicked, at once with its offer to resume. */
  openOffer(link: Link) {
    this.move();
    this.target = { link, offer: true };
    this.shown = true;
  }
  dueAt(latency = 0): number {
    if (this.suppressed || this.target === null || this.shown) return Infinity;
    return this.since + delay(this.target, latency);
  }
  due(now: number, latency = 0) {
    return now >= this.dueAt(latency);
  }
  ready(target: Target | null, now: number, latency = 0) {
    if (this.suppressed || !target) {
      this.target = null;
      this.shown = false;
      this.copied_until = 0;
      this.chosen = null;
      return false;
    }
    if (!this.target || !same(this.target, target)) {
      const upgraded = this.shown && sameLink(this.target?.link, target.link) && !!target.file;
      this.target = target;
      this.since = now;
      this.shown = upgraded;
      this.copied_until = 0;
      this.chosen = null;
      return this.shown;
    }
    if (!this.shown && target.link) {
      if (target.file) this.target = target;
      else if (this.target.pending_file !== target.pending_file)
        this.target = { ...this.target, pending_file: target.pending_file };
    }
    if (!this.shown) this.shown = now - this.since >= delay(this.target, latency);
    return this.shown;
  }
}
