//! A provider's brand mark, or its glyph when the host cannot show images.
import { Provider, adapter } from "./providers";
import { fg, type Token } from "./palette";
import { Writer, displayWidth, writeEllipsis } from "./text";

/** The visible columns of a moving mark, with an exclusive right edge. */
export type MarkClip = { left: number; right: number };
/** Places a brand mark at a cell; false when it cannot. */
export type Marks = (provider: Provider, col: number, row: number, clip?: MarkClip) => boolean;

/** The glyph a provider shows where its mark can't, in a brand-ish token. */
const glyph_tokens: Partial<Record<Provider, Token>> = { claude: "hot" };
/** Writes `provider`'s mark in the two cells at `col`, `row`: a placed image
 * when `marks` can place one, else its glyph. Leaves the background alone
 * and the foreground changed. */
export function writeMark(
  w: Writer,
  provider: Provider,
  col: number,
  row: number,
  marks: Marks | null,
  width = 2,
): void {
  const placed = marks?.(provider, col, row) ?? false;
  w.write(`\x1b[${row + 1};${col + 1}H`);
  if (placed) {
    w.write("  ");
    return;
  }
  const glyph = adapter(provider).glyph;
  w.write(fg(glyph_tokens[provider] ?? "text"));
  writeEllipsis(w, glyph, width);
  w.splat(" ", width - Math.min(width, displayWidth(glyph)));
}
