//! A row in Corgi setup's options: › while selected, then a name, and at the
//! right edge "● On" or "○ Off" for an on/off setting, the choice in use
//! with ▾ for a dropdown, or a slider's level. The import picker draws
//! Herdr's handoff switch with it, in setup and onboarding alike.
import * as palette from "./palette";
import * as i18n from "./i18n";
import { Style, colors, type Rgb } from "./palette";
import { Writer, displayWidth, writeEllipsis, sat } from "./text";

/** A row's styles, on its background. */
export interface Row {
  text: string;
  label: string;
  accent: string;
  muted: string;
  quiet: string;
  warn: string;
  background: Rgb;
}
export let normal: Row, selected: Row;
palette.derived(() => {
  const text = new Style({ fg: "text", bg: "surface" }).sgr();
  normal = {
    text,
    label: text,
    accent: new Style({ fg: "accent", bg: "surface" }).sgr(),
    muted: new Style({ fg: "muted", bg: "surface" }).sgr(),
    quiet: new Style({ fg: "faint", bg: "surface" }).sgr(),
    warn: new Style({ fg: "warm", bg: "surface" }).sgr(),
    background: colors.surface,
  };
  selected = {
    text: new Style({ fg: "text", bg: "selected" }).sgr(),
    label: new Style({ fg: "strong", bg: "selected", bold: true }).sgr(),
    accent: new Style({ fg: "accent", bg: "selected" }).sgr(),
    muted: new Style({ fg: "muted", bg: "selected" }).sgr(),
    // Faint is too dim on a selected row.
    quiet: new Style({ fg: "muted", bg: "selected" }).sgr(),
    warn: new Style({ fg: "warm", bg: "selected" }).sgr(),
    background: colors.selected,
  };
});
const at = (x: number, y: number) => `\x1b[${y + 1};${x + 1}H`;

/** Paints the row from `x`, `width` wide, with › while `here`; returns its styles. */
export function fill(w: Writer, x: number, y: number, width: number, here: boolean, cursor_inset = 2): Row {
  const p = here ? selected : normal;
  w.write(at(x, y) + p.text);
  w.splat(" ", width);
  if (here) w.write(at(x + cursor_inset, y) + p.accent + "›");
  return p;
}
/** An on/off setting: its name, and an icon before it in the column where
 * options keep their ● and ○. */
export interface Toggle {
  label: string;
  on: boolean;
  /** Whether the cursor is on the row. */
  here: boolean;
  /** All dim while it can't change. */
  disabled?: boolean;
  glyph?: string;
  label_inset?: number;
  /** Draws an adornment after the full label, within the given room. */
  after_label?: (x: number, room: number) => void;
  /** A quiet word after the name, where it fits. */
  detail?: string;
  /** The name starts in the marks' column, as a slider's does, with no room for a glyph. */
  flush?: boolean;
}
/** An on/off setting's row: its name, and On or Off at the right edge. */
export function drawToggle(w: Writer, x: number, y: number, width: number, t: Toggle): void {
  const p = fill(w, x, y, width, t.here, t.label_inset === undefined ? 2 : 1),
    disabled = t.disabled ?? false;
  if (t.glyph) w.write(at(x + 4, y) + (disabled ? p.quiet : p.label) + t.glyph);
  const { end, room } = drawValue(
    w,
    p,
    x,
    y,
    width,
    t.label,
    t.on ? "● " + i18n.t`On` : "○ " + i18n.t`Off`,
    t.on && !disabled ? p.accent : p.quiet,
    disabled,
    t.label_inset ?? (t.flush ? 4 : 6),
    t.detail,
  );
  if (t.after_label && room > 0) {
    w.write(at(end, y) + p.label);
    t.after_label(end, room);
  }
}
/** A dropdown setting's row: its name, and the choice in use with ▾ at the
 * right edge, marked and green like On while `on`. */
export function drawChoice(
  w: Writer,
  x: number,
  y: number,
  width: number,
  label: string,
  choice: string,
  on: boolean,
  here: boolean,
): void {
  const p = fill(w, x, y, width, here);
  drawValue(w, p, x, y, width, label, `${on ? "●" : "○"} ${choice} ▾`, on ? p.accent : p.quiet);
}
/** A slider's row: its name where options keep their marks, and its level at
 * the right edge, green while on. */
export function drawLevel(
  w: Writer,
  x: number,
  y: number,
  width: number,
  label: string,
  level: number,
  here: boolean,
  disabled = false,
  detail = "",
) {
  const p = fill(w, x, y, width, here),
    t = track(x, width),
    value = level === 0 ? i18n.t`Off` : `${level}%`,
    value_x = t.end + 1 - displayWidth(value);
  w.write(at(t.start, y) + (disabled ? p.quiet : p.label));
  writeEllipsis(w, label, sat(value_x - 1, t.start));
  drawDetail(w, p, y, t.start + displayWidth(label), value_x - 1, detail);
  w.write(at(value_x, y) + (level === 0 || disabled ? p.quiet : p.accent) + value);
}
/** `detail`, quiet, two cells after a name that ends at `end`, when it fits before `limit`. */
function drawDetail(w: Writer, p: Row, y: number, end: number, limit: number, detail: string) {
  if (detail && end + 2 + displayWidth(detail) <= limit) w.write(at(end + 2, y) + p.quiet + detail);
}
/** The columns a slider's track spans under its row: from its name to its level's end. */
export function track(x: number, width: number): { start: number; end: number } {
  return { start: x + 4, end: x + width - 3 };
}
function drawValue(
  w: Writer,
  p: Row,
  x: number,
  y: number,
  width: number,
  label: string,
  value: string,
  style: string,
  disabled = false,
  label_inset = 6,
  detail = "",
) {
  const value_x = x + width - 2 - displayWidth(value),
    label_x = x + label_inset,
    end = label_x + displayWidth(label);
  w.write(at(label_x, y) + (disabled ? p.quiet : p.label));
  writeEllipsis(w, label, sat(value_x - 1, label_x));
  drawDetail(w, p, y, end, value_x - 1, detail);
  w.write(at(value_x, y) + style + value);
  return { end, room: sat(value_x - 1, end) };
}
