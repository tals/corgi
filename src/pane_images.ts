import type { Image, ImagePlacement } from "./pane/surface";
import type { Cell } from "./fork_hero";
import * as hostImages from "./host_images";
import * as viewerNative from "./viewer_native";
import { Rect } from "./layout";

type Read = (id: string, offset: number) => Promise<string | null>;
interface Asset {
  image: Image;
  received?: hostImages.Source;
  displayed?: Picture;
  used: boolean;
  loading: Promise<void>;
}
interface Picture {
  id: string;
  data: hostImages.Source;
  regions: Map<number | string, Rect>;
  pixels?: Uint8Array | null;
}
interface Drawing {
  image: hostImages.Image;
  used: boolean;
}
interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  full_width: number;
  full_height: number;
}
/** Images belong to the viewer, with ids isolated from both child programs and
 * Corgi's own graphics. Whole images keep their original encoding. */
export class Images {
  private assets = new Map<string, Asset>();
  private drawings = new Map<string, Drawing>();
  private transfer: Promise<void> = Promise.resolve();
  constructor(private wake: () => void) {}

  begin(): void {
    for (const asset of this.assets.values()) asset.used = false;
    for (const drawing of this.drawings.values()) drawing.used = false;
  }
  /** Shows the images in `rect`. A `hidden` pane's stay with the host, unshown. */
  draw(
    frame: hostImages.FrameImages,
    placements: ImagePlacement[],
    rect: Rect,
    cell: Cell,
    read: Read,
    hidden = false,
  ): void {
    for (const p of placements) {
      const crop = clip(p, rect, cell);
      if (!crop) continue;
      // XXX: Remove for next protocol bump. Older daemons only send the generation.
      const slot = p.image.slot ?? p.image.id;
      let asset = this.assets.get(slot);
      if (asset?.image.id !== p.image.id) {
        asset = { image: p.image, displayed: asset?.displayed, used: false, loading: Promise.resolve() };
        this.assets.set(slot, asset);
        const pending = asset;
        asset.loading = this.transfer.then(() => this.load(slot, pending, read));
        this.transfer = asset.loading;
      }
      // A completed transfer can be overtaken before the next draw. Only
      // replace the previous picture when we can also place the new one.
      if (asset.received) {
        asset.displayed = { id: p.image.id, data: asset.received, regions: new Map() };
        asset.received = undefined;
      }
      const picture = asset.displayed;
      if (!asset.used && picture?.id === p.image.id) picture.regions.clear();
      asset.used = true;
      if (!picture) continue;
      const source = sourceRect(p, picture);
      if (!source) continue;
      const scaled = canScale(p, crop, source, picture.data);
      const key = scaled ? picture.id : cropKey(picture.id, source, crop);
      let drawing = this.drawings.get(key);
      if (!drawing) {
        const pixels = scaled ? picture.data : cropped(picture, source, crop);
        if (!pixels) continue;
        drawing = { image: new hostImages.Image(pixels), used: true };
        this.drawings.set(key, drawing);
      }
      drawing.used = true;
      if (hidden) frame.keep(drawing.image);
      else {
        const x = rect.x * cell.width + crop.x,
          y = rect.y * cell.height + crop.y;
        frame.show(drawing.image, {
          col: Math.floor(x / cell.width),
          row: Math.floor(y / cell.height),
          x: x % cell.width,
          y: y % cell.height,
          z: p.z,
          ...(scaled ? { cols: p.width, rows: p.height, slice: true } : {}),
        });
      }
    }
  }
  /** Forgets what this frame no longer shows. */
  end(): void {
    for (const [key, drawing] of this.drawings) if (!drawing.used) this.drawings.delete(key);
    for (const [key, asset] of this.assets) if (!asset.used) this.assets.delete(key);
  }
  clear(): void {
    this.begin();
    this.end();
  }
  /** Also used by deterministic tests to await the current image transfers. */
  async settled(): Promise<void> {
    await Promise.all([...this.assets.values()].map(asset => asset.loading));
  }
  private async load(slot: string, asset: Asset, read: Read): Promise<void> {
    const { image } = asset;
    if (this.assets.get(slot) !== asset) return;
    const { width, height, bytes } = image;
    const zlib = (image.format & 0x80) !== 0;
    const format = image.format & 0x7f;
    const size = width * height * (format === 24 ? 3 : 4);
    if (
      !Number.isInteger(image.format) ||
      image.format < 0 ||
      image.format > 255 ||
      (format !== 24 && format !== 32 && format !== 100) ||
      ![width, height, bytes].every(n => Number.isInteger(n) && n > 0) ||
      width > 10000 ||
      height > 10000 ||
      size > 10_000_000 ||
      bytes > 10_000_000 ||
      (!zlib && format !== 100 && bytes !== size)
    )
      return;

    const source = new Uint8Array(bytes);
    try {
      for (let offset = 0; offset < bytes;) {
        const chunk = await read(image.id, offset);
        if (this.assets.get(slot) !== asset || chunk === null) return;
        const data = Buffer.from(chunk, "base64");
        if (!data.length || offset + data.length > bytes) return;
        source.set(data, offset);
        offset += data.length;
      }
    } catch {
      // The image or pane can disappear while chunks are in flight.
      return;
    }
    asset.received = { source, width, height, format, zlib };
    this.wake();
  }
}

/** Source coordinates belong to the displayed picture. An incoming crop
 * could reveal pixels the program never placed. Match by Kitty placement
 * ID, or by the relative source region for anonymous and placeholder runs. */
function sourceRect(p: ImagePlacement, picture: Picture): Rect | undefined {
  const { image, source_x: x, source_y: y, source_width: w, source_height: h } = p;
  const key = p.placement_id || [x / image.width, y / image.height, w / image.width, h / image.height].join(",");
  if (picture.id === image.id) {
    const region = new Rect(x, y, w, h);
    picture.regions.set(key, region);
    return region;
  }
  // A single anonymous placement can change its crop as well as its position.
  if (!p.placement_id && picture.regions.size === 1) {
    const [id, region] = picture.regions.entries().next().value!;
    if (typeof id === "string") return region;
  }
  return picture.regions.get(key);
}

/** Let the terminal scale the original image directly onto whole cells.
 * Partial cells still need exact pixel crops to stay inside the pane. */
function canScale(p: ImagePlacement, crop: Crop, source: Rect, image: hostImages.Source): boolean {
  return (
    source.x === 0 &&
    source.y === 0 &&
    source.w === image.width &&
    source.h === image.height &&
    crop.width === crop.full_width &&
    crop.height === crop.full_height &&
    [p.x, p.y, p.width, p.height].every(Number.isInteger)
  );
}

function cropKey(id: string, source: Rect, crop: Crop): string {
  return JSON.stringify([id, source, crop.width, crop.height, crop.left, crop.top, crop.full_width, crop.full_height]);
}

function cropped(picture: Picture, source: Rect, crop: Crop): hostImages.Pixels | null {
  const { data } = picture;
  if (picture.pixels === undefined)
    picture.pixels = data.format === 100 || data.zlib ? viewerNative.decodeImage(data) : data.source;
  return picture.pixels
    ? { rgba: raster(picture.pixels, data, source, crop), width: crop.width, height: crop.height }
    : null;
}

function clip(p: ImagePlacement, rect: Rect, cell: Cell): Crop | null {
  const x = Math.round(p.x * cell.width),
    y = Math.round(p.y * cell.height);
  const full_width = Math.round(p.width * cell.width),
    full_height = Math.round(p.height * cell.height);
  const left = Math.max(0, -x),
    top = Math.max(0, -y);
  const width = Math.min(full_width - left, rect.w * cell.width - Math.max(0, x));
  const height = Math.min(full_height - top, rect.h * cell.height - Math.max(0, y));
  if (width <= 0 || height <= 0 || width * height > 16_000_000) return null;
  return { x: Math.max(0, x), y: Math.max(0, y), width, height, left, top, full_width, full_height };
}

/** Resample the visible source rectangle into exact host pixels. Sending it at
 * native size avoids rounding a partial cell up over a divider or overlay. */
function raster(data: Uint8Array, image: hostImages.Source, source: Rect, crop: Crop): Uint8Array {
  const channels = image.format === 24 ? 3 : 4;
  const out = new Uint8Array(crop.width * crop.height * 4);
  for (let y = 0; y < crop.height; y++) {
    const sy = Math.max(
      source.y,
      Math.min(source.y + source.h - 1, source.y + ((y + crop.top + 0.5) * source.h) / crop.full_height - 0.5),
    );
    const y0 = Math.floor(sy),
      y1 = Math.min(y0 + 1, source.y + source.h - 1),
      fy = sy - y0;
    for (let x = 0; x < crop.width; x++) {
      const sx = Math.max(
        source.x,
        Math.min(source.x + source.w - 1, source.x + ((x + crop.left + 0.5) * source.w) / crop.full_width - 0.5),
      );
      const x0 = Math.floor(sx),
        x1 = Math.min(x0 + 1, source.x + source.w - 1),
        fx = sx - x0;
      const positions = [
        (y0 * image.width + x0) * channels,
        (y0 * image.width + x1) * channels,
        (y1 * image.width + x0) * channels,
        (y1 * image.width + x1) * channels,
      ];
      const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
      const dest = (y * crop.width + x) * 4;
      let alpha = 0;
      for (let i = 0; i < 4; i++) alpha += weights[i] * (channels === 4 ? data[positions[i] + 3] : 255);
      for (let c = 0; c < 3; c++) {
        let color = 0;
        for (let i = 0; i < 4; i++)
          color += data[positions[i] + c] * weights[i] * (channels === 4 ? data[positions[i] + 3] : 255);
        out[dest + c] = alpha ? Math.round(color / alpha) : 0;
      }
      out[dest + 3] = Math.round(alpha);
    }
  }
  return out;
}
