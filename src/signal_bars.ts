import * as hostImages from "./host_images";
import * as palette from "./palette";
import type { Quality } from "./connection_stats";
import type { Cell } from "./fork_hero";
import type * as dropdown from "./dropdown";

const key = (cell: Cell, amount: number) =>
  `${cell.width}x${cell.height}:${[palette.colors.surface, palette.colors.line, palette.colors.accent, palette.colors.warm, ...(amount ? [palette.colors.bg] : [])].join(";")}`;

/** The cells the four bars share. */
export const cells = 2;

/** Whether bars can be drawn in cells this size. */
export function fits(cell: Cell): boolean {
  return cell.width >= 4 && cell.height >= 4 && cell.width * cell.height <= 16384;
}

/** Four bars across `cells` cells, each about twice as wide as the gaps
 * between them, clear of the cell's top and bottom edges. */
export function pixels(quality: Quality, cell: Cell, fade = 0): Uint8Array {
  const width = cell.width * cells,
    gap = Math.max(1, Math.round(width / 12)),
    bar = Math.floor((width - 3 * gap) / 4),
    left = Math.floor((width - 4 * bar - 3 * gap) / 2),
    pad = Math.max(1, Math.round(cell.height / 8)),
    bottom = cell.height - pad,
    amount = Math.round(Math.max(0, Math.min(1, fade)) * 100),
    tint = (rgb: palette.Rgb) => (amount > 0 ? palette.mix(rgb, palette.colors.bg, amount) : rgb),
    out = new Uint8Array(width * cell.height * 4);
  for (let y = 0; y < cell.height; y++)
    for (let x = 0; x < width; x++) {
      const at = x - left,
        index = Math.floor(at / (bar + gap));
      const filled =
        at >= 0 &&
        index < 4 &&
        at % (bar + gap) < bar &&
        y < bottom &&
        y >= bottom - Math.round(((index + 1) * (bottom - pad)) / 4);
      const color = filled
        ? tint(index < quality ? palette.colors[quality >= 3 ? "accent" : "warm"] : palette.colors.line)
        : palette.colors.surface;
      out.set([...color, filled ? 255 : 0], (y * width + x) * 4);
    }
  return out;
}

/** Each quality's bars as last drawn, and the cell size and colors they
 * were drawn for. */
const drawn = new Map<string, { key: string; image: hostImages.Image }>();
/** Drops cached signal bar images (used by pooled test viewers). */
export function clearCache(): void {
  drawn.clear();
}

/** Shows `quality`'s bars from column `col` of row `row`; on `top`, over
 * what the frame covers, for bars inside the box that covers it. `fade`
 * (0–1) blends the bars toward `bg` for dimmed sidebar previews. */
export function place(
  frame: hostImages.FrameImages,
  quality: Quality,
  col: number,
  row: number,
  cell: Cell,
  top = false,
  fade = 0,
): void {
  const amount = Math.round(Math.max(0, Math.min(1, fade)) * 100),
    slot = `${quality}:${amount}`;
  let bars = drawn.get(slot);
  if (bars?.key !== key(cell, amount)) {
    const image = new hostImages.Image({
      rgba: pixels(quality, cell, fade),
      width: cells * cell.width,
      height: cell.height,
    });
    drawn.set(slot, (bars = { key: key(cell, amount), image }));
  }
  frame.show(bars.image, { col, row, top });
}

/** `quality`'s bars as a dropdown note's runs: blank cells under the
 * picture on a frame that shows pictures, else glyphs. */
export function runs(quality: Quality, frame: hostImages.FrameImages | null): dropdown.Run[] {
  if (frame && fits(frame.cell))
    return [[" ".repeat(cells), "line", (col, row) => place(frame, quality, col, row, frame.cell, true)]];
  const color = quality >= 3 ? "accent" : "warm";
  return [..."▂▄▆█"].map((bar, i): dropdown.Run => [bar, i < quality ? color : "line"]);
}
