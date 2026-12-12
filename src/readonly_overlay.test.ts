import { test, expect } from "bun:test";
import { Rect } from "./layout";
import * as palette from "./palette";
import * as readonlyOverlay from "./readonly_overlay";
import * as terminalPalette from "./terminal_palette";
import { Writer, displayWidth } from "./text";

function plain(ansi: string): string {
  return ansi.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

function rowsOf(ansi: string, b: Rect): string[] {
  const out: string[] = Array(b.h).fill("");
  let row = 0;
  for (const part of ansi.matchAll(/\x1b\[[0-?]*[ -/]*[@-~]|[^\x1b]+/g)) {
    const v = part[0];
    if (v.startsWith("\x1b[")) {
      if (v.endsWith("H")) {
        const [r = 1] = v.slice(2, -1).split(";").map(Number);
        row = r - 1 - b.y;
      }
      continue;
    }
    if (row >= 0 && row < b.h) out[row] += v;
  }
  return out;
}

test("layout stays strictly inside card bounds at wide, narrow, short, and unframed sizes", () => {
  for (const framed of [true, false]) {
    for (const box of [new Rect(0, 0, 100, 24), new Rect(4, 2, 44, 14), new Rect(0, 0, 18, 5), new Rect(0, 0, 10, 4)]) {
      const lay = readonlyOverlay.layout(box, "a-very-long-external-manager-name", framed, "Could not unlock");
      expect(lay.inner.contains(lay.button.x, lay.button.y)).toBe(true);
      expect(lay.button.x + lay.button.w).toBeLessThanOrEqual(lay.inner.x + lay.inner.w);
      expect(lay.headingY).toBeGreaterThanOrEqual(lay.inner.y);
      expect(lay.headingY).toBeLessThan(lay.inner.y + lay.inner.h);
      expect(lay.button.y).toBeLessThan(lay.inner.y + lay.inner.h);
      if (lay.errorY !== null) expect(lay.errorY).toBeLessThan(lay.inner.y + lay.inner.h);
    }
  }
});

test("draw fades the rendered background through braille mist, preserves row width across wide glyphs, and renders unlock errors", () => {
  const b = new Rect(0, 0, 88, 22);
  const bg = new Writer();
  for (let y = 0; y < b.h; y++) {
    bg.write(`\x1b[${y + 1};1H`);
    bg.write(
      y === 0
        ? "╭─ ← New tab ─ Manage agents ─╮".padEnd(b.w, "─")
        : "│ " + "漢字Claude Code  me@acme.com  Opus 4.6  ".repeat(2).slice(0, b.w - 6) + "  │",
    );
  }
  const out = new Writer();
  readonlyOverlay.draw(out, bg.s, b, "aprofile", {
    framed: true,
    focused: true,
    error: "Accounts are read-only while managed externally.",
  });
  const text = plain(out.s);
  expect(text).toContain("Agents are managed by aprofile");
  expect(text).toContain("Override and unlock");
  expect(text).toContain("Accounts are read-only while managed externally.");
  expect(text).toContain("Manage agents");
  expect(text).toContain("╭─");
  expect(text).toContain("╰─");
  expect(/[\u2801-\u28ff]/.test(text)).toBe(true);
  expect(text).toContain("Claude");
  // Every rendered row matches the exact box width (no shift from wide glyphs straddling coreLeft).
  for (const row of rowsOf(out.s, b)) expect(displayWidth(row)).toBe(b.w);
});

test("override button keeps >= 4.5:1 text contrast on both dark Corgi and light Animal Style themes", () => {
  const lightHost: terminalPalette.Colors = {
    foreground: [30, 34, 42],
    background: [248, 249, 250],
    ansi: [
      [30, 34, 42],
      [180, 40, 40],
      [30, 120, 60],
      [160, 110, 20],
      [40, 90, 180],
      [140, 50, 160],
      [20, 120, 140],
      [220, 224, 228],
      [100, 108, 116],
      [200, 60, 60],
      [40, 140, 70],
      [180, 120, 25],
      [55, 110, 200],
      [160, 70, 180],
      [30, 140, 160],
      [255, 255, 255],
    ],
  };
  try {
    for (const [theme, host] of [
      ["corgi", null],
      ["animal_style", lightHost],
    ] as const) {
      palette.use(theme, host);
      for (const [focused, hovered] of [
        [false, false],
        [true, false],
        [true, true],
      ]) {
        const c = readonlyOverlay.buttonColors(focused, hovered);
        expect(terminalPalette.contrast(c.btnFg, c.btnBg)).toBeGreaterThanOrEqual(4.5);
        expect(terminalPalette.contrast(c.keyFg, c.keyBg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  } finally {
    palette.use("corgi", null);
  }
});
