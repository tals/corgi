//! The brand marks untitled tabs wear: each drawn at the host's cell size as
//! a Kitty image, and drawn again when the font or the theme changes.
import * as hostImages from "./host_images";
import * as palette from "./palette";
import { contrast } from "./terminal_palette";
import { art } from "./assets/brand_icons";
import { brands, type Brand } from "./process_name";
import { rasterize, type Layer } from "./path_raster";
import type { Cell } from "./fork_hero";
import { Rect } from "./layout";
import type { MarkClip } from "./provider_mark";

/** The columns a mark takes in its tab, after the number. */
export const cols = 2;
/** A one-color mark that would barely show on the tabs takes their ink. */
const min_contrast = 1.5;
let fills = new Map<Brand, { layers: Layer[]; colors: string }>();
palette.derived(() => {
  fills = new Map();
});
/** A mark's paths in the colors its tabs draw them. */
export function fill(brand: Brand) {
  let out = fills.get(brand);
  if (!out) {
    const rgb = (hex: string) => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)) as palette.Rgb;
    const layers = art[brand].layers.map(([color, d]) => ({
      d,
      rgb: color === "ink" ? palette.colors.text : rgb(color),
    }));
    if (
      layers.length === 1 &&
      [palette.colors.surface, palette.colors.selected].some(g => contrast(layers[0].rgb, g) < min_contrast)
    )
      layers[0] = { d: layers[0].d, rgb: palette.colors.text };
    out = { layers, colors: layers.map(l => l.rgb.join(",")).join(" ") };
    fills.set(brand, out);
  }
  return out;
}
/** A mark's side in pixels, a tenth of its two cells' box in from each edge,
 * and how far down its cell it starts. The half cell the number's badge
 * leaves on its right gives as much room before the mark as after it. */
export function size(cell: Cell): { side: number; top: number } {
  const box = Math.min(cell.height, cols * cell.width),
    side = Math.max(1, box - 2 * Math.round(box / 10));
  return { side, top: Math.floor((cell.height - side) / 2) };
}
/** Each mark as last drawn, and the size and colors it was drawn at. */
const drawn = new Map<string, { key: string; image: hostImages.Image }>();
/** Drops cached tab mark images (used by pooled test viewers). */
export function clearCache(): void {
  drawn.clear();
}

/** Shows `brand`'s mark at column `col` of row `row`; `top` when it sits in
 * a card drawn over the rest, and `fade` (0–1) blends it toward `bg` for
 * dimmed sidebar previews. */
export function place(
  frame: hostImages.FrameImages,
  brand: Brand,
  col: number,
  row: number,
  cell: Cell,
  top = false,
  fade = 0,
  clip?: MarkClip,
): boolean {
  const { side } = size(cell);
  const amount = Math.round(Math.max(0, Math.min(1, fade)) * 100);
  const slot = `${brand}:${amount}`;
  let mark = drawn.get(slot);
  if (mark?.key !== key(brand, cell, amount)) {
    const layers =
      amount > 0
        ? fill(brand).layers.map(layer => ({ d: layer.d, rgb: palette.mix(layer.rgb, palette.colors.bg, amount) }))
        : fill(brand).layers;
    const rgba = rasterize(layers, art[brand].view, side, side);
    drawn.set(
      slot,
      (mark = { key: key(brand, cell, amount), image: new hostImages.Image({ rgba, width: side, height: side }) }),
    );
  }
  const y = size(cell).top;
  if (!clip || (col >= clip.left && col + cols <= clip.right)) return frame.show(mark.image, { col, row, y, top });
  const left = col * cell.width,
    start = Math.max(left, clip.left * cell.width),
    end = Math.min(left + side, clip.right * cell.width);
  if (end <= start) return false;
  return frame.show(mark.image, {
    col: Math.floor(start / cell.width),
    row,
    x: start % cell.width,
    y,
    top,
    region: new Rect(start - left, 0, end - start, side),
  });
}
function key(brand: Brand, cell: Cell, amount: number) {
  return `${cell.width}x${cell.height} ${fill(brand).colors} ${amount ? palette.colors.bg.join(",") : ""}`;
}
