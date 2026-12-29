import { test, expect } from "bun:test";
import * as terminalPalette from "./terminal_palette";
import {
  Style,
  available_themes,
  bgRgb,
  colors,
  fgRgb,
  luminance,
  mix,
  painted,
  use,
  type Rgb,
  type Token,
} from "./palette";
import { panel } from "./sidebar";
import { activeBackground, blend, dist, look, parse, sectionBackground } from "./workspace_tint";

const host = (foreground: Rgb, background: Rgb) => ({ foreground, background, ansi: Array(16).fill(null) });
const day = host([74, 69, 67], [247, 247, 247]),
  night = host([192, 202, 245], [26, 27, 38]);

test("a saved tint is a whole percent from 0 to 100", () => {
  for (const value of [0, 50, 100]) expect(parse(value)).toBe(value);
  for (const value of [-1, 101, 2.5, "50", null, undefined, NaN, true]) expect(parse(value), String(value)).toBeNull();
});
test("blend takes fractions and dist measures between colors", () => {
  expect(blend([100, 50, 0], [0, 0, 0], 0)).toEqual([100, 50, 0]);
  expect(blend([100, 50, 0], [0, 0, 0], 0.03)).toEqual([97, 49, 0]);
  expect(blend([100, 50, 0], [0, 0, 0], 2)).toEqual([0, 0, 0]);
  expect(blend([100, 50, 0], [0, 0, 0], -1)).toEqual([100, 50, 0]);
  expect(dist([0, 0, 0], [3, 4, 0])).toBe(5);
});
test("the workspace section tint leans toward text, short of the selected tint, on every theme", () => {
  let lighter = 0,
    darker = 0;
  try {
    for (const theme of available_themes)
      for (const terminal of [null, night, day]) {
        use(theme, terminal);
        const where = `${theme} on ${terminal === null ? "no host" : terminal === day ? "day" : "night"}`;
        expect(sectionBackground(0), where).toBeNull();
        // A background left to a terminal of unknown colors has no tint (below).
        if (terminal === null && painted() === null) continue;
        const bg = [...colors.bg] as Rgb;
        const dark = luminance(bg) < luminance(colors.text);
        for (const value of [5, 50, 100]) {
          const tinted = sectionBackground(value)!;
          if (dark) expect(luminance(tinted), `${where} at ${value}`).toBeGreaterThan(luminance(bg));
          else expect(luminance(tinted), `${where} at ${value}`).toBeLessThan(luminance(bg));
          expect(dist(bg, tinted), `${where} at ${value}`).toBeLessThan(dist(bg, colors.selected));
          const hover = mix(tinted, colors.selected, 50);
          expect(dist(colors.selected, tinted), `${where} at ${value}`).toBeGreaterThan(dist(hover, tinted));
          expect(dist(hover, tinted), `${where} at ${value}`).toBeGreaterThan(0);
        }
        if (dark) lighter += 1;
        else darker += 1;
        let last = 0;
        for (let value = 0; value <= 100; value += 1) {
          const now = dist(bg, sectionBackground(value) ?? bg);
          expect(now, `${where} at ${value}`).toBeGreaterThanOrEqual(last);
          if (value > 0) expect(now, `${where} at ${value}`).toBeGreaterThan(0);
          last = now;
        }
      }
    // Hand-edited values below a slider step stay monotonic on palettes
    // whose smallest blend moves only some channels.
    const dracula = host([248, 248, 242], [40, 42, 54]);
    for (const theme of available_themes) {
      use(theme, dracula);
      const bg = [...colors.bg] as Rgb;
      let last = 0;
      for (let value = 1; value <= 100; value += 1) {
        const now = dist(bg, sectionBackground(value)!);
        expect(now, `${theme} on dracula at ${value}`).toBeGreaterThanOrEqual(last);
        last = now;
      }
    }
  } finally {
    use(undefined, null);
  }
  // Both directions are exercised: Animal Style on a light terminal darkens.
  expect(lighter).toBeGreaterThan(0);
  expect(darker).toBeGreaterThan(0);
});
test("the workspace section tint stays off on a terminal background of unknown colors", () => {
  try {
    // Animal Style leaves bg to the terminal; without its colors, `bg` is
    // Corgi's dark guess, and a tint from it would be a dark band on a light terminal.
    use("animal_style", null);
    expect(painted()).toBeNull();
    for (const value of [1, 50, 100]) expect(sectionBackground(value), `at ${value}`).toBeNull();
    // Corgi paints its own background then, so its tint stays.
    use("corgi", null);
    expect(painted()).not.toBeNull();
    expect(sectionBackground(100)).not.toBeNull();
    // Once the terminal reports its colors, the tint follows them again.
    use("animal_style", day);
    expect(sectionBackground(100)).not.toBeNull();
  } finally {
    use(undefined, null);
  }
});
test("the workspace section tint keeps text readable on saturated terminal backgrounds", () => {
  const hosts = [
    host([179, 6, 91], [12, 252, 139]),
    host([12, 252, 139], [179, 6, 91]),
    host([41, 23, 181], [233, 212, 18]),
  ];
  try {
    for (const theme of available_themes)
      for (const terminal of hosts) {
        use(theme, terminal);
        const ground = [...colors.bg] as Rgb;
        let last = 0;
        for (let value = 1; value <= 100; value++) {
          const tinted = sectionBackground(value)!;
          const distance = dist(ground, tinted);
          expect(distance).toBeGreaterThan(0);
          expect(distance).toBeGreaterThanOrEqual(last);
          expect(distance).toBeLessThan(dist(ground, colors.selected));
          last = distance;
          for (const ink of ["muted", "text", "strong", "accent", "warm", "hot", "gold"] as Token[])
            for (const background of [tinted, mix(tinted, colors.selected, 50)])
              expect(
                terminalPalette.contrast(colors[ink], background),
                `${theme} ${ink} at ${value}`,
              ).toBeGreaterThanOrEqual(4.5);
        }
      }
  } finally {
    use(undefined, null);
  }
});
test("an untinted section looks as the sidebar does, hover halfway to the selected tint", () => {
  const plain = look(0, 0);
  expect(plain.section.panel).toBe(panel);
  // Today's fade steps, from `muted` past `faint` to the napping-agent gray.
  const nap = mix(colors.faint, colors.bg, 50);
  expect(plain.section.stale_names).toEqual(
    [
      mix(colors.muted, colors.faint, 40),
      mix(colors.muted, colors.faint, 80),
      mix(colors.faint, nap, 20),
      mix(colors.faint, nap, 60),
      nap,
    ].map(rgb => new Style({ bg: "bg" }).sgr() + fgRgb(rgb)),
  );
  expect(plain.section.hover).toBe(new Style({ fg: "muted" }).sgr() + bgRgb(mix(colors.bg, colors.selected, 50)));
  expect(plain.section.ground).toEqual(colors.bg);
  expect(plain.section.tinted).toBe(false);
  expect(plain.active).toBeNull();
  const tinted = look(60, 0).section,
    ground = sectionBackground(60)!;
  expect(tinted.ground).toEqual(ground);
  expect(tinted.panel).toBe(new Style({ fg: "muted" }).sgr() + bgRgb(ground));
  expect(tinted.hover).toBe(new Style({ fg: "muted" }).sgr() + bgRgb(mix(ground, colors.selected, 50)));
  expect(tinted.tinted).toBe(true);
  // Stale names sit on the tint, the darkest `faint` halfway into it.
  expect(tinted.stale_names.every(style => style.includes(bgRgb(ground)))).toBe(true);
  expect(tinted.stale_names[4]).toEndWith(`\x1b[38;2;${mix(colors.faint, ground, 50).join(";")}m`);
});
test("looks are worked out once per pair of tints, and again after the colors change", () => {
  const day = host([74, 69, 67], [247, 247, 247]);
  try {
    use("corgi", null);
    const first = look(40, 0);
    expect(look(40, 0)).toBe(first);
    expect(look(41, 0)).not.toBe(first);
    // Another theme: new colors, not the cached ones.
    use("animal_style", day);
    const other = look(40, 0);
    expect(other).not.toBe(first);
    expect(other.section.ground).toEqual(sectionBackground(40)!);
    expect(other.section.ground).not.toEqual(first.section.ground);
    // Animal Style without the terminal's colors leaves `bg` as a guess: no tint.
    use("animal_style", null);
    expect(look(40, 0).section.tinted).toBe(false);
    // Once the terminal reports its colors, the tint is back.
    use("animal_style", day);
    expect(look(40, 0).section.tinted).toBe(true);
    expect(look(40, 0).section.ground).toEqual(other.section.ground);
  } finally {
    use(undefined, null);
  }
});
test("the active band sits beyond the section tint and short of the selected tint, readable, on every theme", () => {
  const values = [0, 5, 50, 95, 100];
  let checked = 0;
  try {
    for (const theme of available_themes)
      for (const terminal of [null, night, day]) {
        use(theme, terminal);
        const where = `${theme} on ${terminal === null ? "no host" : terminal === day ? "day" : "night"}`;
        for (const section of values) expect(activeBackground(section, 0), `${where} ${section}/0`).toBeNull();
        // A background left to a terminal of unknown colors has no band either.
        if (terminal === null && painted() === null) {
          for (const active of values.slice(1)) expect(activeBackground(50, active), `${where}`).toBeNull();
          expect(look(50, 50).active).toBeNull();
          continue;
        }
        const bg = [...colors.bg] as Rgb,
          dark = luminance(bg) < luminance(colors.text);
        for (const section of values)
          for (const active of values.slice(1)) {
            const at = `${where} at ${section}/${active}`,
              band = activeBackground(section, active)!,
              ground = sectionBackground(section) ?? bg,
              hover = mix(band, colors.selected, 50);
            // Closer to the plain background than the selected tint is.
            expect(dist(bg, band), at).toBeLessThan(dist(bg, colors.selected));
            // A hovered row stands out from the band, and the selected one more.
            expect(dist(colors.selected, band), at).toBeGreaterThan(dist(hover, band));
            expect(dist(hover, band), at).toBeGreaterThan(0);
            // Beyond the section tint, on its side of the background.
            expect(dist(bg, band), at).toBeGreaterThan(dist(bg, ground));
            if (dark) expect(luminance(band), at).toBeGreaterThan(luminance(bg));
            else expect(luminance(band), at).toBeLessThan(luminance(bg));
            for (const ink of ["muted", "text", "strong", "accent", "warm", "hot", "gold"] as Token[])
              expect(terminalPalette.contrast(colors[ink], band), `${at} ${ink}`).toBeGreaterThanOrEqual(4.5);
            // Either slider only strengthens it.
            const stronger = values.filter(v => v > active);
            for (const more of stronger)
              expect(dist(bg, activeBackground(section, more)!), `${at} to ${more}`).toBeGreaterThanOrEqual(
                dist(bg, band),
              );
            for (const more of values.filter(v => v > section))
              expect(dist(bg, activeBackground(more, active)!), `${at} from ${more}`).toBeGreaterThanOrEqual(
                dist(bg, band),
              );
            // The look draws on it.
            const area = look(section, active).active!;
            expect(area.ground, at).toEqual(band);
            expect(area.panel, at).toBe(new Style({ fg: "muted" }).sgr() + bgRgb(band));
            expect(area.hover, at).toBe(new Style({ fg: "muted" }).sgr() + bgRgb(hover));
            expect(area.tinted, at).toBe(true);
            checked += 1;
          }
      }
    // At full strength the band reaches the same ceiling whatever the section tint,
    // so the active tint alone stands out as much as on a tinted list.
    use("corgi", null);
    for (const section of [0, 50, 100])
      expect(activeBackground(section, 100), `section ${section}`).toEqual(activeBackground(0, 100)!);
    expect(dist(activeBackground(100, 100)!, sectionBackground(100)!)).toBeGreaterThan(
      dist(sectionBackground(100)!, colors.bg) / 2,
    );
  } finally {
    use(undefined, null);
  }
  expect(checked).toBeGreaterThan(0);
});
test("the active look follows a theme change", () => {
  try {
    use("corgi", null);
    const first = look(50, 80).active!;
    use("animal_style", host([74, 69, 67], [247, 247, 247]));
    const other = look(50, 80).active!;
    expect(other).not.toBe(first);
    expect(other.ground).toEqual(activeBackground(50, 80)!);
    expect(other.ground).not.toEqual(first.ground);
  } finally {
    use(undefined, null);
  }
});
test("either tint only ever strengthens the band, a unit at a time included", () => {
  // A terminal background whose smallest blends move one channel before another.
  const dusk = host([205, 214, 244], [30, 30, 46]);
  try {
    for (const theme of available_themes) {
      use(theme, dusk);
      const bg = [...colors.bg] as Rgb,
        strength = (section: number, active: number) => dist(bg, activeBackground(section, active)!);
      for (let section = 0; section <= 100; section += 7) {
        let last = dist(bg, sectionBackground(section) ?? bg);
        for (let active = 1; active <= 100; active++) {
          const now = strength(section, active);
          expect(now, `${theme} at ${section}/${active}`).toBeGreaterThanOrEqual(last);
          last = now;
        }
      }
      for (const active of [1, 3, 50, 100]) {
        let last = 0;
        for (let section = 0; section <= 100; section++) {
          const now = strength(section, active);
          expect(now, `${theme} at ${section}/${active}`).toBeGreaterThanOrEqual(last);
          expect(now, `${theme} at ${section}/${active}`).toBeGreaterThan(dist(bg, sectionBackground(section) ?? bg));
          last = now;
        }
      }
    }
  } finally {
    use(undefined, null);
  }
});
