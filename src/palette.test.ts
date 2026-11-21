import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as terminalPalette from "./terminal_palette";
import {
  contrast,
  Style,
  fg,
  bg,
  underline,
  fgRgb,
  bgRgb,
  writeFg,
  keycap,
  mix,
  termhtmlTheme,
  colors,
  workspace,
  derived,
  use,
  chosen,
  painted,
  available_themes,
  blend,
  dist,
  luminance,
  sectionTint,
  type Rgb,
  type Token,
} from "./palette";
test("text tokens stay readable on the backgrounds the guide allows", () => {
  for (const ink of ["faint", "muted", "text", "strong", "accent", "warm", "hot", "gold"] as Token[]) {
    for (const ground of ["bg", "surface"] as Token[]) expect(contrast(ink, ground)).toBeGreaterThanOrEqual(4.5);
    if (ink !== "faint") expect(contrast(ink, "selected")).toBeGreaterThanOrEqual(4.5);
  }
  expect(contrast("line", "bg")).toBeGreaterThanOrEqual(2.2);
});
test("Animal Style takes its colors from the terminal and leaves bg to it", () => {
  use("corgi");
  const text = colors.text,
    own = { text: fg("text"), rgb: [...text] as Rgb, bg: bg("bg") },
    tokyo_night = {
      foreground: [192, 202, 245] as Rgb,
      background: [26, 27, 38] as Rgb,
      ansi: [null, [247, 118, 142], [158, 206, 106], [224, 175, 104], ...Array(12).fill(null)] as (Rgb | null)[],
    };
  let derivedText = "";
  derived(() => (derivedText = fg("text")));
  try {
    use("animal_style", tokyo_night);
    expect(bg("bg")).toBe("\x1b[49m");
    expect(new Style({ fg: "text", bg: "bg" }).sgr()).toBe("\x1b[0;38;2;192;202;245;49m");
    // Tokyo Night's background is dark enough for Corgi to keep too.
    expect(bg("bg", "corgi")).toBe("\x1b[49m");
    expect(colors.bg).toEqual([26, 27, 38]);
    expect(text).toEqual([192, 202, 245]);
    expect(derivedText).toBe("\x1b[38;2;192;202;245m");
    // Setup's swatches show each theme in its own colors.
    expect(fg("text", "corgi")).toBe(own.text);
    // A background too mid-toned for readable text is deepened and painted.
    use("animal_style", { foreground: [255, 255, 255], background: [234, 51, 35], ansi: Array(16).fill(null) });
    expect(bg("bg")).toBe(`\x1b[48;2;${colors.bg.join(";")}m`);
    expect(colors.bg[0]).toBeLessThan(234);
    // Without the terminal's colors, Corgi's own on the terminal's background.
    use("animal_style");
    expect(text).toEqual(own.rgb);
    expect(bg("bg")).toBe("\x1b[49m");
  } finally {
    use("corgi");
  }
  expect(bg("bg")).toBe(own.bg);
  expect(bg("bg", "animal_style")).toBe("\x1b[49m");
  expect(derivedText).toBe(own.text);
  use("corgi", tokyo_night);
  expect(fg("text", "animal_style")).toBe("\x1b[38;2;192;202;245m");
  expect(fg("text")).toBe(own.text);
  expect(bg("bg")).toBe("\x1b[49m");
  expect(colors.bg).toEqual([26, 27, 38]);
  // A light background is Corgi's to paint over with its own.
  use("corgi", { foreground: [0, 0, 0], background: [250, 250, 250], ansi: Array(16).fill(null) });
  expect(bg("bg")).toBe(own.bg);
  use("corgi");
});
test("styles, underlines, computed colors and keycaps render the current colors to SGR", () => {
  const rgb = (token: Token) => colors[token].join(";");
  expect(fg("accent")).toBe(`\x1b[38;2;${rgb("accent")}m`);
  expect(bg("surface")).toBe(`\x1b[48;2;${rgb("surface")}m`);
  expect(new Style({ fg: "strong", bg: "bg", bold: true }).sgr()).toBe(
    `\x1b[0;1;38;2;${rgb("strong")};48;2;${rgb("bg")}m`,
  );
  expect(new Style().sgr()).toBe("\x1b[0m");
  expect(underline("line")).toBe(`\x1b[58:2::${colors.line.join(":")}m`);
  expect(fgRgb([1, 2, 3])).toBe("\x1b[38;2;1;2;3m");
  expect(bgRgb([1, 2, 3])).toBe("\x1b[48;2;1;2;3m");
  let out = "";
  writeFg({ write: value => (out += value) }, [4, 5, 6]);
  expect(out).toBe("\x1b[38;2;4;5;6m");
  expect(keycap).toBe(`\x1b[0;1;38;2;${rgb("strong")};48;2;${rgb("line")}m`);
  expect(contrast("strong", "line")).toBeGreaterThanOrEqual(4.5);
});
test("mix blends toward the second color", () => {
  expect(mix([100, 50, 0], [0, 0, 0], 0)).toEqual([100, 50, 0]);
  expect(mix([100, 50, 0], [0, 0, 0], 50)).toEqual([50, 25, 0]);
  expect(mix([100, 50, 0], [0, 0, 0], 100)).toEqual([0, 0, 0]);
});
test("blend takes fractions and dist measures between colors", () => {
  expect(blend([100, 50, 0], [0, 0, 0], 0)).toEqual([100, 50, 0]);
  expect(blend([100, 50, 0], [0, 0, 0], 0.03)).toEqual([97, 49, 0]);
  expect(blend([100, 50, 0], [0, 0, 0], 2)).toEqual([0, 0, 0]);
  expect(blend([100, 50, 0], [0, 0, 0], -1)).toEqual([100, 50, 0]);
  expect(dist([0, 0, 0], [3, 4, 0])).toBe(5);
});
test("the workspace section tint leans toward text, short of the selected tint, on every theme", () => {
  const day = { foreground: [74, 69, 67] as Rgb, background: [247, 247, 247] as Rgb, ansi: Array(16).fill(null) },
    night = { foreground: [192, 202, 245] as Rgb, background: [26, 27, 38] as Rgb, ansi: Array(16).fill(null) };
  let lighter = 0,
    darker = 0;
  try {
    for (const theme of available_themes)
      for (const host of [null, night, day]) {
        use(theme, host);
        const where = `${theme} on ${host === null ? "no host" : host === day ? "day" : "night"}`;
        expect(sectionTint(0), where).toBeNull();
        // A background left to a terminal of unknown colors has no tint (below).
        if (host === null && painted() === null) continue;
        const bg = [...colors.bg] as Rgb;
        const dark = luminance(bg) < luminance(colors.text);
        for (const value of [5, 50, 100]) {
          const tinted = sectionTint(value)!;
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
          const now = dist(bg, sectionTint(value) ?? bg);
          expect(now, `${where} at ${value}`).toBeGreaterThanOrEqual(last);
          if (value > 0) expect(now, `${where} at ${value}`).toBeGreaterThan(0);
          last = now;
        }
      }
    // Hand-edited values below a slider step stay monotonic on palettes
    // whose smallest blend moves only some channels.
    const dracula = { foreground: [248, 248, 242] as Rgb, background: [40, 42, 54] as Rgb, ansi: Array(16).fill(null) };
    for (const theme of available_themes) {
      use(theme, dracula);
      const bg = [...colors.bg] as Rgb;
      let last = 0;
      for (let value = 1; value <= 100; value += 1) {
        const now = dist(bg, sectionTint(value)!);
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
  const day = { foreground: [74, 69, 67] as Rgb, background: [247, 247, 247] as Rgb, ansi: Array(16).fill(null) };
  try {
    // Animal Style leaves bg to the terminal; without its colors, `bg` is
    // Corgi's dark guess, and a tint from it would be a dark band on a light terminal.
    use("animal_style", null);
    expect(painted()).toBeNull();
    for (const value of [1, 50, 100]) expect(sectionTint(value), `at ${value}`).toBeNull();
    // Corgi paints its own background then, so its tint stays.
    use("corgi", null);
    expect(painted()).not.toBeNull();
    expect(sectionTint(100)).not.toBeNull();
    // Once the terminal reports its colors, the tint follows them again.
    use("animal_style", day);
    expect(sectionTint(100)).not.toBeNull();
  } finally {
    use(undefined, null);
  }
});
test("workspace tint keeps text readable on saturated terminal backgrounds", () => {
  const hosts = [
    { foreground: [179, 6, 91] as Rgb, background: [12, 252, 139] as Rgb, ansi: Array(16).fill(null) },
    { foreground: [12, 252, 139] as Rgb, background: [179, 6, 91] as Rgb, ansi: Array(16).fill(null) },
    { foreground: [41, 23, 181] as Rgb, background: [233, 212, 18] as Rgb, ansi: Array(16).fill(null) },
  ];
  try {
    for (const theme of available_themes)
      for (const host of hosts) {
        use(theme, host);
        const ground = [...colors.bg] as Rgb;
        let last = 0;
        for (let value = 1; value <= 100; value++) {
          const tinted = sectionTint(value)!;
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
test("termhtml's corgi theme matches the palette", () => {
  expect(readFileSync(resolve(import.meta.dir, "../termhtml/index.html"), "utf8")).toContain(termhtmlTheme());
});
test("unpicked, a light terminal gets Animal Style and only a painted background goes to the host", () => {
  const day = { foreground: [74, 69, 67] as Rgb, background: [247, 247, 247] as Rgb, ansi: Array(16).fill(null) },
    night = { foreground: [192, 202, 245] as Rgb, background: [26, 27, 38] as Rgb, ansi: Array(16).fill(null) };
  try {
    use(undefined, day);
    expect(chosen(undefined)).toBe("animal_style");
    expect(painted()).toBeNull();
    // Corgi paints its own over a light terminal.
    use("corgi", day);
    expect(painted()).toEqual([24, 27, 32]);
    use(undefined, night);
    expect(chosen(undefined)).toBe("corgi");
    // Night is dark enough for Corgi to keep.
    expect(painted()).toBeNull();
    expect(chosen("animal_style")).toBe("animal_style");
  } finally {
    use(undefined, null);
  }
});
test("workspace structural color follows ANSI blue in Animal Style and degrades to muted on monochrome themes", () => {
  const ansi = (overrides: Record<number, Rgb>): (Rgb | null)[] =>
    Array.from({ length: 16 }, (_, i) => overrides[i] ?? null);
  try {
    // Corgi theme uses its own cool steel-blue.
    use("corgi", null);
    expect(workspace[2]).toBeGreaterThan(workspace[0]);
    expect(workspace[2]).toBeGreaterThan(workspace[1]);
    // Animal Style dark: takes the terminal's ANSI blue, distinct from accent green.
    use("animal_style", {
      foreground: [192, 202, 245],
      background: [26, 27, 38],
      ansi: ansi({ 2: [158, 206, 106], 4: [122, 162, 247] }),
    });
    expect(workspace[2]).toBeGreaterThan(workspace[0]);
    expect(workspace).not.toEqual(colors.accent);
    // Animal Style light: darkens ANSI blue enough to read on light grounds.
    use("animal_style", {
      foreground: [76, 79, 105],
      background: [239, 241, 245],
      ansi: ansi({ 2: [64, 160, 43], 4: [30, 102, 245] }),
    });
    expect(workspace[2]).toBeGreaterThan(workspace[0]);
    expect(workspace[0]).toBeLessThan(120);
    // Monochrome terminal: falls back to muted gray instead of injecting an unrelated hue.
    use("animal_style", {
      foreground: [220, 220, 220],
      background: [24, 24, 24],
      ansi: ansi({ 4: [150, 150, 150], 12: [180, 180, 180] }),
    });
    expect(workspace).toEqual(colors.muted);
  } finally {
    use("corgi", null);
  }
});
