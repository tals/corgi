//! The workspace list's background tints: the section tint shades the whole
//! list, the active tint adds to it under the workspaces auto-order keeps on
//! top. Both blend the sidebar's background toward its text color, so
//! lighter on dark and darker on light, stop short of the selected row's
//! tint and keep text readable.
import * as palette from "./palette";
import * as terminalPalette from "./terminal_palette";
import { Style, bgRgb, colors, fgRgb, mix, type Rgb, type Token } from "./palette";

/** A saved tint: a whole percent from 0 to 100, else null, which reads as off. */
export function parse(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
}
/** `palette.mix` by a fraction `t` from 0 to 1, for blends finer than whole percents. */
export function blend(a: Rgb, b: Rgb, t: number): Rgb {
  const share = Math.min(1, Math.max(0, t));
  return a.map((v, i) => Math.round(v + (b[i] - v) * share)) as Rgb;
}
/** Euclidean distance between two colors. */
export function dist(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The inks text and markers take on a tint; 4.6:1 leaves room for channel
 * rounding at intermediate slider values. */
const inks: Token[] = ["muted", "text", "strong", "accent", "warm", "hot", "gold"];
function readable(share: number): boolean {
  const ground = blend(colors.bg, colors.text, share);
  return inks.every(ink => terminalPalette.contrast(colors[ink], ground) >= 4.6);
}
/** How far toward `text` a tint may go: `toward_selected` of the way to the
 * selected tint, between 0.02 and `most` of the way to `text`, and lowered
 * until every ink stays readable on it. */
function cap(toward_selected: number, most: number): number {
  const span = dist(colors.bg, colors.text),
    wanted =
      span === 0 ? 0.02 : Math.min(most, Math.max(0.02, (toward_selected * dist(colors.bg, colors.selected)) / span));
  if (readable(wanted)) return wanted;
  let lo = 0,
    hi = wanted;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (readable(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}
/** Looks by tint values, until the theme or the terminal's colors change. */
const looks = new Map<string, { section: AreaLook; active: AreaLook | null }>();
/** The section tint's share at 100, within 45% of the way to `selected`;
 * and the band's at an active tint of 100, within 80% of the way, leaving
 * hover room between the band and `selected`. */
let section_cap = 0,
  band_cap = 0;
palette.derived(() => {
  section_cap = cap(0.45, 0.25);
  band_cap = Math.max(section_cap, cap(0.8, 0.35));
  looks.clear();
});
/** `bg` blended toward `text` by `share`, or where it rounds back to `from` or
 * short of it, by the least share that gets past `from`: a tint above 0 never
 * steps back, and stronger slider values never come out weaker. */
function beyond(share: number, from: Rgb): Rgb {
  const past = (t: number) => dist(colors.bg, blend(colors.bg, colors.text, t)) > dist(colors.bg, from);
  if (past(share)) return blend(colors.bg, colors.text, share);
  let lo = share,
    hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (past(mid)) hi = mid;
    else lo = mid;
  }
  return blend(colors.bg, colors.text, hi);
}
/** The workspace section's background for a tint from 0 to 100, or null at 0.
 * Null as well when the theme leaves the background to a terminal that did
 * not report its colors: `bg` is then only a guess, and a tint from it could
 * paint a dark band on a light terminal. */
export function sectionBackground(section: number): Rgb | null {
  if (!(section > 0) || palette.backgroundGuessed()) return null;
  return beyond((Math.min(section, 100) / 100) * section_cap, colors.bg);
}
/** The active workspaces' background for both tints, or null while the
 * active tint is 0: the active tint takes its share of the room left between
 * the section tint and the band's ceiling, so at 100 the band reaches the
 * ceiling whatever the section tint, and always sits beyond the section's
 * background. Null too when `bg` is only a guess. */
export function activeBackground(section: number, active: number): Rgb | null {
  if (!(active > 0) || palette.backgroundGuessed()) return null;
  const ground = (Math.min(Math.max(section, 0), 100) / 100) * section_cap,
    share = ground + (Math.min(active, 100) / 100) * (band_cap - ground);
  return beyond(share, sectionBackground(section) ?? colors.bg);
}

/** How a part of the workspace list draws on its background. */
export type AreaLook = {
  /** Plain rows: muted text on `ground`. */
  panel: string;
  /** The area's background; `bg` while untinted. */
  ground: Rgb;
  /** A hovered card: muted text halfway from `ground` to the selected tint,
   * so hover stays quieter than selection. */
  hover: string;
  /** Whether the area has a tint of its own; dim text on it takes muted
   * rather than faint, which would drop below the styleguide's contrast. */
  tinted: boolean;
  /** A stale workspace's name at each auto-order fade step: from `muted`
   * past `faint` down to the napping-agent gray, `faint` halfway into `ground`. */
  stale_names: string[];
  /** The same colors alone, for a row with a background of its own. */
  stale_inks: string[];
};
/** An area on `ground`, or on the sidebar's own background for null. */
function area(ground: Rgb | null): AreaLook {
  const at = ground ?? colors.bg,
    on = ground === null ? new Style({ bg: "bg" }).sgr() : new Style().sgr() + bgRgb(ground),
    nap = mix(colors.faint, at, 50),
    stale_inks = [
      mix(colors.muted, colors.faint, 40),
      mix(colors.muted, colors.faint, 80),
      mix(colors.faint, nap, 20),
      mix(colors.faint, nap, 60),
      nap,
    ].map(fgRgb);
  return {
    panel:
      ground === null ? new Style({ fg: "muted", bg: "bg" }).sgr() : new Style({ fg: "muted" }).sgr() + bgRgb(ground),
    ground: at,
    hover: new Style({ fg: "muted" }).sgr() + bgRgb(mix(at, colors.selected, 50)),
    tinted: ground !== null,
    stale_names: stale_inks.map(ink => on + ink),
    stale_inks,
  };
}
/** The workspace section's look for the section tint, and the active
 * workspaces' look for both tints, null while the active tint is off. */
export function look(section: number, active: number): { section: AreaLook; active: AreaLook | null } {
  const key = `${section},${active}`;
  let found = looks.get(key);
  if (found === undefined) {
    const band = activeBackground(section, active);
    found = { section: area(sectionBackground(section)), active: band === null ? null : area(band) };
    looks.set(key, found);
  }
  return found;
}
