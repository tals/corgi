/**
 * Records a capture's ghostty-host: screenshots once the screen holds still,
 * and videos encoded with the time between scripts cut and the pointer drawn
 * in where it went, in the shape Ghostty gave it, beside a timeline of the
 * pointer, the keys and the script's steps.
 */
import type { FileSink } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import * as palette from "../src/palette";
import * as ghostty_host from "./ghostty_host";

/** Formats a palette RGB triple as a CSS/ImageMagick hex color string. */
const rgbHex = (rgb: palette.Rgb) => "#" + rgb.map(v => v.toString(16).padStart(2, "0")).join("");

/** Flush raw overlay frames to ffmpeg once this many bytes have accumulated. */
const FFMPEG_FLUSH_BYTES = 16 * 1024 * 1024;

/** Frames a second in a video unless asked otherwise. */
export const FPS = 60;

/** The capture's terminal and how it records. */
export interface Screen {
  /** ghostty-host's socket. */
  socket: string;
  /** The frame, in pixels. */
  width: number;
  height: number;
  cols: number;
  rows: number;
  /** A cell's size, and the padding left of and above the grid, in pixels. */
  cell: [number, number];
  padding: [number, number];
  /** Seconds a screenshot or a recording's start may take. */
  wait: number;
  /** Seconds a video opens and closes on, and the most it keeps between scripts. */
  idle: number;
  /** A video's frames a second unless record start names it. */
  fps: number;
}

/** A cell's middle (columns and rows from 1), in pixels. */
export function cellCenter(screen: Screen, col: number, row: number): [number, number] {
  return [screen.padding[0] + (col - 0.5) * screen.cell[0], screen.padding[1] + (row - 0.5) * screen.cell[1]];
}

/** A cell rectangle (columns and rows from 1, inclusive), as [left, top, right, bottom] in pixels. */
export function cellBox(
  screen: Screen,
  col1: number,
  row1: number,
  col2: number,
  row2: number,
): [number, number, number, number] {
  const [c1, c2] = [Math.min(col1, col2), Math.max(col1, col2)];
  const [r1, r2] = [Math.min(row1, row2), Math.max(row1, row2)];
  return [
    screen.padding[0] + (c1 - 1) * screen.cell[0],
    screen.padding[1] + (r1 - 1) * screen.cell[1],
    screen.padding[0] + c2 * screen.cell[0],
    screen.padding[1] + r2 * screen.cell[1],
  ];
}

/** What the mouse did (ms since the epoch; pixels in the frame). */
export interface PointerEvent {
  t: number;
  x: number;
  y: number;
  action: ghostty_host.MouseAction["action"];
  button?: ghostty_host.Button;
  /** Wheel notches, up when positive. */
  dy?: number;
  /** True while this event is part of an active glide, false at rest. */
  moving?: boolean;
}

/** When the pointer became the one with this CSS cursor name, as Ghostty asked for it. */
export interface ShapeEvent {
  t: number;
  name: string | null;
}

/** Keys pressed, text typed or pasted, as the script gave them. */
export interface KeyEvent {
  t: number;
  kind: "key" | "type" | "paste";
  value: string;
}

/** A link or file the capture was asked to open, which its stand-in opener noted instead. */
export interface OpenEvent {
  t: number;
  target: string;
}

/** A script command and when it ran; text commands also say the cell they found. */
export interface Step {
  t: number;
  end: number;
  command: string[];
  cell?: [number, number];
}

/** A stretch of time, in ms since the epoch. */
export type Span = [from: number, to: number];

/** A Corgi spotlight overlay: one or more mint-green rings, optional dim veil, orthogonal rail and label card. */
export interface HighlightEvent {
  t: number;
  end: number;
  /** One or more highlighted boxes [left, top, right, bottom] in screen pixels. */
  boxes?: [number, number, number, number][];
  /** Legacy single-box field still supported if boxes is omitted. */
  box?: [number, number, number, number];
  /** Dim the rest of the screen around the highlighted rings and card (like site .sim-dim). */
  dim?: boolean;
  /** Optional label card connected directly to the highlighted box(es) by a mint-green rail. */
  title?: string;
  subtitle?: string;
}

/** Parsed arguments of a `spot` script command. */
export type SpotSpec =
  | { clear: true }
  | {
      clear: false;
      dim: boolean;
      cells: [number, number, number, number][];
      title?: string;
      subtitle?: string;
      ms: number;
    };

/**
 * Parses a `spot` command's arguments:
 *   spot clear
 *   spot [dim|nodim] BOX [BOX ...] -- TITLE [SUBTITLE] [MS]
 *   spot [dim|nodim] BOX [BOX ...] [MS]
 * where each BOX is `col1,row1,col2,row2` (1-based inclusive cell coords).
 */
export function spotOf(args: string[]): SpotSpec | null {
  if (!args.length) return null;
  if (args[0] === "clear") return args.length === 1 ? { clear: true } : null;
  let i = 0;
  let dim = true;
  if (args[0] === "dim" || args[0] === "nodim") {
    dim = args[0] === "dim";
    i = 1;
  }
  const sep = args.indexOf("--", i);
  const boxTokens = sep >= 0 ? args.slice(i, sep) : args.slice(i);
  const cells: [number, number, number, number][] = [];
  let ms = 3200;
  for (let k = 0; k < boxTokens.length; k++) {
    const token = boxTokens[k];
    if (sep < 0 && k === boxTokens.length - 1 && /^\d+$/.test(token)) {
      const n = Number(token);
      if (!Number.isFinite(n) || n <= 0) return null;
      ms = n;
      break;
    }
    const parts = token.split(",");
    if (parts.length !== 4) return null;
    const nums = parts.map(Number);
    if (!nums.every(n => Number.isInteger(n) && n >= 1)) return null;
    cells.push(nums as [number, number, number, number]);
  }
  if (!cells.length) return null;
  let title: string | undefined;
  let subtitle: string | undefined;
  if (sep >= 0) {
    const rest = args.slice(sep + 1);
    if (!rest.length) return null;
    if (rest.length >= 2 && /^\d+$/.test(rest.at(-1)!)) {
      const n = Number(rest.pop()!);
      if (!Number.isFinite(n) || n <= 0) return null;
      ms = n;
    }
    if (rest.length === 1) title = rest[0];
    else if (rest.length === 2) [title, subtitle] = rest;
    else return null;
    if (!title) return null;
  }
  return { clear: false, dim, cells, ...(title && { title }), ...(subtitle && { subtitle }), ms };
}

/** What a recording knows besides its frames. */
export interface Take {
  /** When record start returned and record stop began. */
  from: number;
  to: number;
  /** When scripts ran; the time between them is cut down to idle. */
  scripts: Span[];
  pointer: PointerEvent[];
  shapes: ShapeEvent[];
  keys: KeyEvent[];
  opens: OpenEvent[];
  steps: Step[];
  /** Speed commands; the kept time plays at each one's speed from then on. */
  paces: PaceEvent[];
  /** Visual element highlights shown over the terminal. */
  highlights?: HighlightEvent[];
  /** Render-pipeline lag in ms applied to in-take pointer events so overlays lock to painted frames. */
  pointerLag?: number;
}

export type Video = "mp4" | "gif";

export function video(path: string): Video | null {
  switch (extname(path).toLowerCase()) {
    case ".mp4":
      return "mp4";
    case ".gif":
      return "gif";
    default:
      return null;
  }
}

/** Where a speed-up's badge sits: centered at the video's bottom or top. */
export type Place = "bottom" | "top";

/** How fast the video plays, 1 at real time, and where its badge sits. */
export interface Pace {
  speed: number;
  place: Place;
}

/** A pace from t on, ms since the epoch. */
export interface PaceEvent extends Pace {
  t: number;
}

const realTime: Pace = { speed: 1, place: "bottom" };

/** The fastest a speed command plays. */
export const MAX_SPEED = 1000;

/** A speed command's arguments: a speed from 1 to MAX_SPEED (4, x4 or 2.5) and top or bottom, or reset. */
export function paceOf(args: string[]): Pace | null {
  const [rate, place = "bottom", ...rest] = args;
  if (rate === "reset") return args.length === 1 ? realTime : null;
  if (rest.length || (place !== "bottom" && place !== "top")) return null;
  const match = /^x?(\d+(?:\.\d+)?)$/.exec(rate ?? "");
  const speed = match ? Number(match[1]) : 0;
  return speed >= 1 && speed <= MAX_SPEED ? { speed, place } : null;
}

/** The pace at t: the last change at or before it. */
export function paceAt(events: PaceEvent[], t: number): Pace {
  let pace = realTime;
  for (const event of events) if (event.t <= t) pace = event;
  return pace;
}

/** Throws on timeouts rather than silently capturing an unready screen. */
export async function until<T>(read: () => T | Promise<T>, seconds = 20): Promise<NonNullable<T>> {
  const end = Date.now() + seconds * 1000;
  do {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await Bun.sleep(100);
  } while (Date.now() < end);
  throw Error(`screen did not become ready within ${seconds}s`);
}

/** Frames made on demand, so a long take never holds them all at once. */
interface Frames {
  count: number;
  frame(i: number): Uint8Array;
}

/** RGBA pictures laid over a video, one per frame. */
export interface Layer extends Frames {
  width: number;
  height: number;
}

/**
 * Layers as one stream, each frame's pictures stacked top to bottom from the
 * left, so one pipe keeps them in step; tops says where each one starts.
 */
export function stack(layers: Layer[]): Layer & { tops: number[] } {
  const width = Math.max(...layers.map(layer => layer.width));
  const tops = layers.map((_, i) => layers.slice(0, i).reduce((sum, layer) => sum + layer.height, 0));
  const height = tops.at(-1)! + layers.at(-1)!.height;
  let previous: { parts: Uint8Array[]; frame: Uint8Array } | null = null;
  const frame = (i: number) => {
    const parts = layers.map(layer => layer.frame(i));
    if (previous?.parts.every((part, k) => part === parts[k])) return previous.frame;
    const rgba = new Uint8Array(width * height * 4);
    layers.forEach((layer, k) => {
      if (layer.width === width) {
        rgba.set(parts[k], tops[k] * width * 4);
        return;
      }
      const row = layer.width * 4;
      for (let y = 0; y < layer.height; y++)
        rgba.set(parts[k].subarray(y * row, (y + 1) * row), (tops[k] + y) * width * 4);
    });
    previous = { parts, frame: rgba };
    return rgba;
  };
  return { width, height, tops, count: layers[0].count, frame };
}

/**
 * Runs ffmpeg without blocking, so a relay keeps passing output through
 * meanwhile; frames go to its stdin, made as they are written.
 */
async function ffmpeg(args: string[], frames: Frames | null = null): Promise<void> {
  const p = Bun.spawn(["ffmpeg", "-hide_banner", "-y", "-loglevel", "error", ...args], {
    stdin: frames ? "pipe" : "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const error = new Response(p.stderr).text();
  if (frames) {
    const sink = p.stdin as FileSink;
    try {
      let buffered = 0;
      for (let i = 0; i < frames.count; i++) {
        const chunk = frames.frame(i);
        sink.write(chunk);
        buffered += chunk.byteLength;
        if (buffered >= FFMPEG_FLUSH_BYTES) {
          await sink.flush();
          buffered = 0;
        }
      }
      await sink.end();
    } catch {
      // ffmpeg stopped reading; its error says why.
    }
  }
  const code = await p.exited;
  if (code !== 0) throw Error(`ffmpeg: ${(await error).trim() || `exit ${code}`}`);
}

/**
 * ffmpeg's option for a filter graph read from a file: FFmpeg 7 added
 * -/filter_complex, and FFmpeg 9 dropped the older -filter_complex_script.
 */
const graphOption = (() => {
  let option: string | null = null;
  return () => {
    if (option) return option;
    const version = Bun.spawnSync(["ffmpeg", "-hide_banner", "-version"]).stdout.toString();
    const major = Number(/ffmpeg version n?(\d+)\./.exec(version)?.[1] ?? Infinity);
    return (option = major >= 7 ? "-/filter_complex" : "-filter_complex_script");
  };
})();

/** The screen as a PNG once nothing has been drawn for a while. */
export async function settled(screen: Screen, alive = () => {}): Promise<Uint8Array> {
  const host = new ghostty_host.Host(screen.socket);
  // Let layout and hover timers start before waiting for the screen to hold still.
  await Bun.sleep(300);
  await until(async () => {
    alive();
    return host.settle(700, 1000);
  }, screen.wait);
  return host.png();
}

/** Reads the first line a process prints, within seconds, then drains the rest so it never blocks on a full pipe. */
export async function firstLine(p: { stdout: ReadableStream<Uint8Array> }, seconds: number): Promise<string> {
  const reader = p.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let timer: Timer | undefined;
  const deadline = new Promise<null>(resolve => (timer = setTimeout(() => resolve(null), seconds * 1000)));
  try {
    while (!text.includes("\n")) {
      const chunk = await Promise.race([reader.read(), deadline]);
      if (!chunk) throw Error(`nothing within ${seconds}s`);
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
  }
  void (async () => {
    while (!(await reader.read()).done);
  })().catch(() => {});
  return text.split("\n")[0];
}

/** A recording of the screen at fps, made by ghostty_record.ts; the pointer is drawn in on stop. */
export class Recording {
  private constructor(
    readonly dir: string,
    readonly screen: Screen,
    readonly out: string,
    readonly fps: number,
    /** When its first frame was. */
    readonly start: number,
    private recorder: Bun.Subprocess,
  ) {}

  static async start(dir: string, screen: Screen, out: string, fps: number): Promise<Recording> {
    const log = join(dir, "recording.log");
    const p = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "ghostty_record.ts"),
        screen.socket,
        String(fps),
        join(dir, "recording.mkv"),
      ],
      { stdin: "ignore", stdout: "pipe", stderr: Bun.file(log) },
    );
    try {
      const line = await firstLine(p, screen.wait);
      const start = (JSON.parse(line || "{}") as { start?: number }).start;
      if (typeof start !== "number") throw Error(`the recorder failed: ${readFileSync(log, "utf8")}`);
      return new Recording(dir, screen, out, fps, start, p);
    } catch (error) {
      await end(p);
      throw error;
    }
  }

  /** Stops recording and writes the video and its timeline; returns their paths. */
  async stop(take: Take): Promise<string[]> {
    const log = join(this.dir, "recording.log");
    this.recorder.kill("SIGINT");
    try {
      const stopped = await Promise.race([this.recorder.exited.then(() => true), Bun.sleep(this.screen.wait * 1000)]);
      // A Matroska file reads back without its trailer.
      if (!stopped) await end(this.recorder);
      const code = await this.recorder.exited;
      if (stopped && code !== 0) throw Error(`the recorder failed: ${readFileSync(log, "utf8")}`);
      const times = await encode(this.dir, this.screen, this.out, take, this.start, this.fps);
      const file = timelinePath(this.out);
      writeFileSync(file, `${JSON.stringify(timeline(take, times, this.fps, this.screen, this.out))}\n`);
      return [this.out, file];
    } finally {
      for (const ext of ["mkv", "log"]) rmSync(join(this.dir, `recording.${ext}`), { force: true });
    }
  }

  /** Ends the recording without writing it, when its session closes. */
  abandon(): void {
    // The recorder ends its ffmpeg too.
    this.recorder.kill("SIGTERM");
  }
}

/** Ends a recorder and its ffmpeg, killing it if it doesn't go. */
async function end(p: Bun.Subprocess) {
  p.kill("SIGTERM");
  if (!(await Promise.race([p.exited.then(() => true), Bun.sleep(2000)]))) p.kill("SIGKILL");
  await p.exited;
}

/**
 * The frames to keep from first to last: every one while a script ran, and
 * of each stretch between scripts at most hold, the last lead of them leading
 * into the next script.
 */
export function keep(first: number, last: number, scripts: [number, number][], hold: number, lead: number): number[] {
  const kept: number[] = [];
  let between: number[] = [];
  const close = (end: boolean) => {
    if (between.length <= hold) kept.push(...between);
    else if (end) kept.push(...between.slice(0, hold));
    else kept.push(...between.slice(0, hold - lead), ...between.slice(between.length - lead));
    between = [];
  };
  for (let f = first; f <= last; f++)
    if (scripts.some(([a, b]) => f >= a && f <= b)) {
      close(false);
      kept.push(f);
    } else between.push(f);
  close(true);
  return kept;
}

/** Runs of equal values as [first, last, value], first and last inclusive. */
function runsOf<T>(values: T[]): [number, number, T][] {
  const runs: [number, number, T][] = [];
  values.forEach((value, i) => {
    const run = runs.at(-1);
    if (run && run[2] === value) run[1] = i;
    else runs.push([i, i, value]);
  });
  return runs;
}

/**
 * Which kept frames a video shows when each plays at its speed: in a run at
 * speed s from a, the n-th whenever floor((n - a) / s) steps; and the last,
 * so it closes on the last screen. pick() says the same to ffmpeg's select
 * in the same arithmetic.
 */
export function picks(speeds: number[]): number[] {
  const shown: number[] = [];
  for (const [a, b, s] of runsOf(speeds))
    for (let n = a; n <= b; n++)
      if (Math.floor((n - a) / s) > Math.floor((n - a - 1) / s) || n === speeds.length - 1) shown.push(n);
  return shown;
}

function pick(speeds: number[]): string | null {
  const fast = runsOf(speeds).filter(([, , s]) => s > 1);
  if (!fast.length) return null;
  const within = fast.map(([a, b]) => `between(n,${a},${b})`).join("+");
  const steps = fast.map(([a, b, s]) => `between(n,${a},${b})*gt(floor((n-${a})/${s}),floor((n-${a}-1)/${s}))`);
  return `max(max(1-(${within}),eq(n,${speeds.length - 1})),${steps.join("+")})`;
}

/** Named motion presets for pointer glides. */
export type MotionPreset = "natural" | "gentle" | "snappy" | "direct";

/** A CSS-style cubic-bezier(x1, y1, x2, y2) timing curve, with x1 and x2 in [0, 1]. */
export type CubicBezier = [x1: number, y1: number, x2: number, y2: number];

/** How a pointer glide moves in time and space. */
export interface Motion {
  /** Base preset controlling pacing, overshoot and arc character. */
  preset: MotionPreset;
  /** Custom timing curve overriding the preset's velocity profile. */
  bezier?: CubicBezier;
  /** Explicit signed lateral arc height in px (+ bows down/right, - opposite, 0 straight). */
  arc?: number;
  /** Duration multiplier (default 1; <1 faster, >1 calmer). */
  tempo?: number;
  /** Fixed glide duration in ms, overriding distance-based pacing. */
  ms?: number;
}

export const DEFAULT_MOTION: Motion = { preset: "natural" };

const MOTION_PRESETS: ReadonlySet<MotionPreset> = new Set(["natural", "gentle", "snappy", "direct"]);

function isMotionPreset(value: string): value is MotionPreset {
  return MOTION_PRESETS.has(value as MotionPreset);
}

/**
 * Parses a curve command's arguments:
 *   curve natural|gentle|snappy|direct [arc N|auto] [tempo N] [ms N|auto]
 *   curve X1 Y1 X2 Y2 [arc N|auto] [tempo N] [ms N|auto]
 *   curve arc N | curve tempo N | curve ms N|auto   (updates current base)
 *   curve reset
 */
export function curveOf(args: string[], base: Motion = DEFAULT_MOTION): Motion | null {
  if (!args.length) return null;
  if (args[0] === "reset") return args.length === 1 ? { ...DEFAULT_MOTION } : null;
  const num = (token: string | undefined) => {
    if (token === undefined || !/^-?\d+(?:\.\d+)?$/.test(token)) return NaN;
    return Number(token);
  };
  let next: Motion;
  let i = 0;
  if (isMotionPreset(args[0])) {
    next = { preset: args[0] };
    i = 1;
  } else if (args[0] === "arc" || args[0] === "tempo" || args[0] === "ms") {
    next = { ...base, ...(base.bezier && { bezier: [...base.bezier] as CubicBezier }) };
  } else {
    const [x1, y1, x2, y2] = [num(args[0]), num(args[1]), num(args[2]), num(args[3])];
    if (
      ![x1, y1, x2, y2].every(Number.isFinite) ||
      x1 < 0 ||
      x1 > 1 ||
      x2 < 0 ||
      x2 > 1 ||
      y1 < -2 ||
      y1 > 3 ||
      y2 < -2 ||
      y2 > 3
    )
      return null;
    next = { preset: base.preset, bezier: [x1, y1, x2, y2] };
    i = 4;
  }
  while (i < args.length) {
    const key = args[i++];
    const val = args[i++];
    if (val === undefined) return null;
    switch (key) {
      case "arc":
        if (val === "auto") delete next.arc;
        else {
          const n = num(val);
          if (!Number.isFinite(n) || n < -200 || n > 200) return null;
          next.arc = n;
        }
        break;
      case "tempo": {
        const n = num(val);
        if (!Number.isFinite(n) || n < 0.2 || n > 5) return null;
        next.tempo = n;
        break;
      }
      case "ms":
        if (val === "auto") delete next.ms;
        else {
          const n = num(val);
          if (!Number.isFinite(n) || n < 40 || n > 5000) return null;
          next.ms = n;
        }
        break;
      default:
        return null;
    }
  }
  return next;
}

/**
 * Evaluates a CSS-style cubic-bezier(x1, y1, x2, y2) timing function for x in [0, 1].
 * Newton-Raphson with bisection fallback for monotonic x1, x2 in [0, 1].
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (k: number) => number {
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = -6 * x1 + 3 * x2;
  const cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = -6 * y1 + 3 * y2;
  const cy = 3 * y1;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0,
      hi = 1,
      t = x;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x;
      if (Math.abs(err) < 1e-7) return sampleY(t);
      const d = slopeX(t);
      if (Math.abs(d) < 1e-6) break;
      const next = t - err / d;
      if (next < lo || next > hi) break;
      t = next;
    }
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (sampleX(mid) < x) lo = mid;
      else hi = mid;
    }
    return sampleY((lo + hi) / 2);
  };
}

/** Deterministic float in [0, 1) from integer inputs, so moves vary organically yet repeatably. */
function hashUnit(a: number, b: number, c: number, d: number, salt: number): number {
  let h =
    Math.imul(a | 0, 0x9e3779b1) ^
    Math.imul(b | 0, 0x85ebca77) ^
    Math.imul(c | 0, 0xc2b2ae3d) ^
    Math.imul(d | 0, 0x27d4eb2f) ^
    Math.imul(salt | 0, 0x165667b1);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Deterministic sub-cell aim target inside a cell (exact center when exact is true). */
export function cellTarget(screen: Screen, col: number, row: number, seed = 0, exact = false): [number, number] {
  const [cx, cy] = cellCenter(screen, col, row);
  if (exact) return [cx, cy];
  const ox = (hashUnit(col, row, seed, 1, 11) - 0.5) * 0.48 * screen.cell[0];
  const oy = (hashUnit(col, row, seed, 2, 17) - 0.5) * 0.34 * screen.cell[1];
  return [cx + ox, cy + oy];
}

const presetSpecs: Record<
  MotionPreset,
  {
    timing: (k: number) => number;
    tempoScale: number;
    arcScale: number;
    jitter: number;
    overshoot: "mixed" | "over" | "none";
  }
> = {
  natural: {
    timing: cubicBezier(0.28, 0.04, 0.24, 1.0),
    tempoScale: 1,
    arcScale: 1,
    jitter: 0.06,
    overshoot: "mixed",
  },
  gentle: {
    timing: cubicBezier(0.36, 0.02, 0.26, 1.0),
    tempoScale: 1.25,
    arcScale: 1.15,
    jitter: 0.04,
    overshoot: "none",
  },
  snappy: {
    timing: cubicBezier(0.2, 0.08, 0.18, 1.0),
    tempoScale: 0.78,
    arcScale: 0.7,
    jitter: 0.05,
    overshoot: "over",
  },
  direct: {
    timing: cubicBezier(0.25, 0.05, 0.25, 1.0),
    tempoScale: 0.95,
    arcScale: 0,
    jitter: 0,
    overshoot: "none",
  },
};

const dragTiming = cubicBezier(0.34, 0.02, 0.3, 1.0);
const homingTiming = cubicBezier(0.35, 0.0, 0.25, 1.0);

/** Symmetric cubic ease-in-out, used for UI badge swaps. */
function ease(k: number): number {
  return k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
}

/** Fitts's Law duration for a pixel distance, scaled by preset, drag and optional overrides. */
function distanceDuration(dist: number, drag: boolean, motion: Motion, jitterUnit: number): number {
  if (dist < 2) return 0;
  if (motion.ms !== undefined) return Math.round(motion.ms);
  const spec = presetSpecs[motion.preset];
  const base = drag
    ? Math.min(840, Math.max(340, 240 + 140 * Math.log2(dist / 28 + 1)))
    : Math.min(660, Math.max(120, 75 + 115 * Math.log2(dist / 32 + 1)));
  const vary = 1 + (jitterUnit * 2 - 1) * spec.jitter;
  const scaled = base * spec.tempoScale * (motion.tempo ?? 1) * vary;
  return Math.round(Math.min(4000, Math.max(60, scaled)));
}

/**
 * Duration of a hand's glide in ms: 0 when already at the target, otherwise
 * Fitts's Law pacing scaled by preset, drag and optional custom tempo or ms.
 */
export function glideDuration(
  from: [number, number],
  to: [number, number],
  drag = false,
  motion: Motion = DEFAULT_MOTION,
): number {
  const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const j = hashUnit(Math.round(from[0] * 4), Math.round(from[1] * 4), Math.round(to[0] * 4), Math.round(to[1] * 4), 1);
  return distanceDuration(dist, drag, motion, j);
}

/** Evaluates the two-phase or custom timing curve for a move of length dist. */
function moveTiming(k: number, dist: number, drag: boolean, motion: Motion, hType: number, hMag: number): number {
  if (k <= 0) return 0;
  if (k >= 1) return 1;
  if (motion.bezier) return cubicBezier(...motion.bezier)(k);
  if (drag) return dragTiming(k);
  const spec = presetSpecs[motion.preset];
  if (spec.overshoot === "none" || dist <= 150) return spec.timing(k);
  // Two-phase human pointing: ballistic primary stroke (~78%) + subtle corrective homing (~22%).
  const over = spec.overshoot === "over" || hType < 0.58;
  const ovPx = over
    ? Math.min(4.5, (dist - 150) * 0.009) * (0.65 + hMag * 0.45)
    : -Math.min(4.8, (dist - 150) * 0.01) * (0.65 + hMag * 0.45);
  if (Math.abs(ovPx) < 0.8) return spec.timing(k);
  const split = 0.78;
  const peak = 1 + ovPx / dist;
  if (k <= split) return peak * spec.timing(k / split);
  return peak - (peak - 1) * homingTiming((k - split) / (1 - split));
}

/**
 * Where a hand's glide sits at fraction k in [0, 1]: two-phase ballistic +
 * corrective homing along an asymmetric cubic Bezier wrist arc with deterministic
 * per-move variation, or an explicit custom cubic-bezier / arc.
 */
export function glidePoint(
  from: [number, number],
  to: [number, number],
  k: number,
  drag = false,
  motion: Motion = DEFAULT_MOTION,
): [number, number] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dist = Math.hypot(dx, dy);
  if (dist < 2 || k >= 1) return [to[0], to[1]];
  if (k <= 0) return [from[0], from[1]];
  const [fx, fy, tx, ty] = [
    Math.round(from[0] * 4),
    Math.round(from[1] * 4),
    Math.round(to[0] * 4),
    Math.round(to[1] * 4),
  ];
  const hSide = hashUnit(fx, fy, tx, ty, 2);
  const hScale = hashUnit(fx, fy, tx, ty, 3);
  const hEarly = hashUnit(fx, fy, tx, ty, 4);
  const hLate = hashUnit(fx, fy, tx, ty, 5);
  const hType = hashUnit(fx, fy, tx, ty, 6);
  const hMag = hashUnit(fx, fy, tx, ty, 7);
  const s = moveTiming(k, dist, drag, motion, hType, hMag);
  // Perpendicular unit vector oriented downward/rightward as the positive reference.
  let [nx, ny] = [-dy / dist, dx / dist];
  if (ny < 0 || (ny === 0 && nx < 0)) [nx, ny] = [-nx, -ny];
  let c1 = 0;
  let c2 = 0;
  if (motion.arc !== undefined) {
    // Explicit signed arc: peak lateral displacement matches motion.arc around k=0.38.
    c1 = motion.arc * 1.85;
    c2 = motion.arc * 0.55;
  } else {
    const spec = presetSpecs[motion.preset];
    const baseBow = dist > 24 ? Math.min(34, dist * 0.08) * spec.arcScale * (drag ? 0.25 : 1) : 0;
    if (baseBow > 0) {
      // Natural bias (~65% down/right, ~35% opposite) so consecutive moves don't clone one parabola.
      const sign = hSide < 0.65 ? 1 : -1;
      const bow = baseBow * (0.65 + hScale * 0.7);
      // Asymmetric cubic lateral profile: wider early wrist sweep, straightening into target.
      c1 = sign * bow * (1.4 + hEarly * 0.55);
      const lateRatio = dist > 280 && !drag ? -0.15 + hLate * 0.65 : 0.15 + hLate * 0.45;
      c2 = sign * bow * lateRatio;
    }
  }
  const inv = 1 - k;
  const lat = 3 * inv * inv * k * c1 + 3 * inv * k * k * c2;
  return [from[0] + dx * s + nx * lat, from[1] + dy * s + ny * lat];
}

/**
 * A hand's path between two points: eased along an asymmetric human curve,
 * as [ms from the start, x, y] every 12 ms or so. Returns [] when already
 * within 2 pixels of the target.
 */
export function glide(
  from: [number, number],
  to: [number, number],
  drag = false,
  motion: Motion = DEFAULT_MOTION,
): [number, number, number][] {
  const ms = glideDuration(from, to, drag, motion);
  if (!ms) return [];
  const steps = Math.max(1, Math.round(ms / 12));
  return Array.from({ length: steps }, (_, i) => {
    const [x, y] = glidePoint(from, to, (i + 1) / steps, drag, motion);
    return [Math.round(((i + 1) * ms) / steps), x, y];
  });
}

/** Evaluates one centripetal Catmull-Rom spline segment between p1 and p2 at u in [0, 1]. */
function catmullRom(p0: Point, p1: Point, p2: Point, p3: Point, u: number): Point {
  const step = (a: Point, b: Point) => Math.max(1e-4, Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5);
  const t0 = 0;
  const t1 = t0 + step(p0, p1);
  const t2 = t1 + step(p1, p2);
  const t3 = t2 + step(p2, p3);
  const t = t1 + (t2 - t1) * u;
  const lerp = (a: Point, b: Point, ta: number, tb: number): Point => {
    const f = (t - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  const a1 = lerp(p0, p1, t0, t1);
  const a2 = lerp(p1, p2, t1, t2);
  const a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, t0, t2);
  const b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
}

/**
 * Builds an arc-length-parameterized sampler across 2+ waypoints: 2 points use
 * glidePoint's asymmetric wrist arc; 3+ points glide continuously along a
 * centripetal Catmull-Rom spline with zero stops at intermediate waypoints.
 */
export function pathSampler(
  waypoints: Point[],
  drag = false,
  motion: Motion = DEFAULT_MOTION,
): { ms: number; at: (k: number) => Point } | null {
  const pts: Point[] = [];
  for (const p of waypoints) {
    const prev = pts.at(-1);
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 1) pts.push([p[0], p[1]]);
  }
  if (pts.length < 2) return null;
  if (pts.length === 2) {
    const ms = glideDuration(pts[0], pts[1], drag, motion);
    if (!ms) return null;
    return { ms, at: k => glidePoint(pts[0], pts[1], k, drag, motion) };
  }
  // Build dense arc-length table across centripetal Catmull-Rom segments.
  const samples: Point[] = [pts[0]];
  const cumLen: number[] = [0];
  const subSteps = 24;
  for (let seg = 0; seg < pts.length - 1; seg++) {
    const p1 = pts[seg];
    const p2 = pts[seg + 1];
    const p0: Point = seg > 0 ? pts[seg - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
    const p3: Point = seg + 2 < pts.length ? pts[seg + 2] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
    for (let j = 1; j <= subSteps; j++) {
      const pt = catmullRom(p0, p1, p2, p3, j / subSteps);
      const prev = samples.at(-1)!;
      samples.push(pt);
      cumLen.push(cumLen.at(-1)! + Math.hypot(pt[0] - prev[0], pt[1] - prev[1]));
    }
  }
  const totalLen = cumLen.at(-1)!;
  if (totalLen < 2) return null;
  const first = pts[0];
  const last = pts.at(-1)!;
  const jitter = hashUnit(
    Math.round(first[0] * 4),
    Math.round(first[1] * 4),
    Math.round(last[0] * 4),
    Math.round(last[1] * 4),
    9,
  );
  const ms = distanceDuration(totalLen, drag, motion, jitter);
  const timing = motion.bezier ? cubicBezier(...motion.bezier) : drag ? dragTiming : presetSpecs[motion.preset].timing;
  const startTan = unitVector(samples[0], samples[1]);
  const endTan = unitVector(samples.at(-2)!, samples.at(-1)!);
  const at = (k: number): Point => {
    if (k <= 0) return [first[0], first[1]];
    if (k >= 1) return [last[0], last[1]];
    const s = timing(k);
    if (s < 0) return [first[0] + startTan[0] * s * totalLen, first[1] + startTan[1] * s * totalLen];
    if (s > 1) return [last[0] + endTan[0] * (s - 1) * totalLen, last[1] + endTan[1] * (s - 1) * totalLen];
    const target = s * totalLen;
    let lo = 0,
      hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const span = cumLen[hi] - cumLen[lo];
    const f = span > 0 ? (target - cumLen[lo]) / span : 0;
    return [
      samples[lo][0] + (samples[hi][0] - samples[lo][0]) * f,
      samples[lo][1] + (samples[hi][1] - samples[lo][1]) * f,
    ];
  };
  return { ms, at };
}

function unitVector(a: Point, b: Point): Point {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return d > 1e-6 ? [(b[0] - a[0]) / d, (b[1] - a[1]) / d] : [0, 0];
}

/** Samples a continuous multi-waypoint glide as [ms from start, x, y] every 12 ms or so. */
export function glidePath(
  waypoints: Point[],
  drag = false,
  motion: Motion = DEFAULT_MOTION,
): [number, number, number][] {
  const sampler = pathSampler(waypoints, drag, motion);
  if (!sampler) return [];
  const steps = Math.max(1, Math.round(sampler.ms / 12));
  return Array.from({ length: steps }, (_, i) => {
    const [x, y] = sampler.at((i + 1) / steps);
    return [Math.round(((i + 1) * sampler.ms) / steps), x, y];
  });
}

/** The pointer shapes drawn. */
export type Shape = "arrow" | "hand" | "grab" | "text" | "ew" | "ns" | "move";

/** Ghostty's CSS cursor names with a drawing of their own. */
const shapeNames: Record<string, Shape> = {
  pointer: "hand",
  grab: "hand",
  grabbing: "grab",
  text: "text",
  "vertical-text": "text",
  "ew-resize": "ew",
  "col-resize": "ew",
  "e-resize": "ew",
  "w-resize": "ew",
  "ns-resize": "ns",
  "row-resize": "ns",
  "n-resize": "ns",
  "s-resize": "ns",
  move: "move",
  "all-scroll": "move",
};

/** The shape drawn for a cursor's name; default and names without a drawing get the arrow. */
export function shapeOf(name: string | null): Shape {
  return (name && shapeNames[name]) || "arrow";
}

/** The last entry at or before t, by binary search over entries sorted by t. */
function at<T extends { t: number }>(list: T[], t: number): number {
  let [lo, hi] = [0, list.length - 1];
  if (hi < 0 || list[0].t > t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where the pointer was at t: partway between two steps of a glide, or null before it first moved. */
export function positionAt(events: PointerEvent[], t: number): [number, number] | null {
  const i = at(events, t);
  if (i < 0) return null;
  const [a, b] = [events[i], events[i + 1]];
  if (!b || b.t === a.t) return [a.x, a.y];
  // Active glides carry moving=true so brief host hiccups never freeze and teleport.
  const active = a.moving !== undefined ? a.moving : b.t - a.t <= 50;
  if (!active) return [a.x, a.y];
  const k = (t - a.t) / (b.t - a.t);
  return [a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k];
}

/** The pointer's shape at t. */
export function shapeAt(shapes: ShapeEvent[], t: number): Shape {
  const i = at(shapes, t);
  return shapeOf(i < 0 ? null : shapes[i].name);
}

type Point = [number, number];
/** A filled polygon, or a segment thickened to radius r. */
type Part = { polygon: Point[] } | { from: Point; to: Point; r: number };

function segmentDistance(x: number, y: number, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - (ax + k * dx), y - (ay + k * dy));
}

/** Distance from a part's edge, negative inside it. */
function signed(x: number, y: number, part: Part): number {
  if ("r" in part) return segmentDistance(x, y, part.from, part.to) - part.r;
  const points = part.polygon;
  let inside = false,
    edge = Infinity;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [points[i], points[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    edge = Math.min(edge, segmentDistance(x, y, points[i], points[j]));
  }
  return inside ? -edge : edge;
}

const arrowhead = (tip: Point, back: Point, half: number): Part => {
  const [dx, dy] = [back[0] - tip[0], back[1] - tip[1]];
  const length = Math.hypot(dx, dy);
  const [nx, ny] = [(-dy / length) * half, (dx / length) * half];
  return {
    polygon: [tip, [back[0] + nx, back[1] + ny], [back[0] - nx, back[1] - ny]],
  };
};

/** Each shape's body in units where the arrow is 17.6 tall, with the point it points with. */
const designs: Record<Shape, { parts: Part[]; hotspot: Point }> = {
  arrow: {
    parts: [
      {
        polygon: [
          [0, 0],
          [0, 15.5],
          [3.6, 12.1],
          [6.2, 17.6],
          [8.4, 16.6],
          [5.9, 11.2],
          [10.8, 11.2],
        ],
      },
    ],
    hotspot: [0, 0],
  },
  hand: {
    parts: [
      { from: [4.5, 1.9], to: [4.5, 10], r: 1.6 },
      { from: [7.5, 7.4], to: [7.5, 10.5], r: 1.35 },
      { from: [10.3, 8.1], to: [10.3, 11], r: 1.25 },
      { from: [12.8, 9.2], to: [12.8, 11.6], r: 1.1 },
      { from: [1, 10.4], to: [3.4, 13.6], r: 1.2 },
      {
        polygon: [
          [2.9, 9.4],
          [14, 10],
          [13.6, 14.4],
          [11.9, 17.4],
          [5.4, 17.4],
          [3, 14.6],
        ],
      },
    ],
    hotspot: [4.5, 0.3],
  },
  grab: {
    parts: [
      { from: [4.4, 5.2], to: [4.4, 9.6], r: 1.45 },
      { from: [7.3, 4.6], to: [7.3, 9.6], r: 1.45 },
      { from: [10.2, 5.0], to: [10.2, 9.8], r: 1.4 },
      { from: [12.8, 6.2], to: [12.8, 10.4], r: 1.25 },
      { from: [1.6, 9.4], to: [3.6, 12.2], r: 1.3 },
      {
        polygon: [
          [3.1, 8.6],
          [13.9, 9.0],
          [13.4, 13.6],
          [11.6, 16.4],
          [5.4, 16.4],
          [3.2, 13.8],
        ],
      },
    ],
    hotspot: [8.0, 9.5],
  },
  text: {
    parts: [
      { from: [3, 1.4], to: [3, 15.6], r: 0.9 },
      { from: [1, 1], to: [5, 1], r: 0.8 },
      { from: [1, 16], to: [5, 16], r: 0.8 },
    ],
    hotspot: [3, 8.5],
  },
  ew: {
    parts: [
      { from: [5, 8], to: [15, 8], r: 1.1 },
      arrowhead([0, 8], [5.5, 8], 4.2),
      arrowhead([20, 8], [14.5, 8], 4.2),
    ],
    hotspot: [10, 8],
  },
  ns: {
    parts: [
      { from: [8, 5], to: [8, 15], r: 1.1 },
      arrowhead([8, 0], [8, 5.5], 4.2),
      arrowhead([8, 20], [8, 14.5], 4.2),
    ],
    hotspot: [8, 10],
  },
  move: {
    parts: [
      { from: [4.5, 10], to: [15.5, 10], r: 1.1 },
      { from: [10, 4.5], to: [10, 15.5], r: 1.1 },
      arrowhead([0, 10], [4.8, 10], 3.8),
      arrowhead([20, 10], [15.2, 10], 3.8),
      arrowhead([10, 0], [10, 4.8], 3.8),
      arrowhead([10, 20], [10, 15.2], 3.8),
    ],
    hotspot: [10, 10],
  },
};

/** Parts' extent as [[left, right], [top, bottom]], for drawing only near them. */
function bounds(parts: Part[]): [number, number][] {
  const ends = parts.flatMap(part =>
    "r" in part
      ? [part.from, part.to].flatMap(([x, y]) => [
          [x - part.r, y - part.r],
          [x + part.r, y + part.r],
        ])
      : part.polygon,
  );
  return [0, 1].map(axis => [Math.min(...ends.map(p => p[axis])), Math.max(...ends.map(p => p[axis]))]);
}

/** Each design's extent in its units. */
const extents = Object.fromEntries(
  Object.entries(designs).map(([shape, { parts }]) => [shape, bounds(parts)]),
) as Record<Shape, [number, number][]>;

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Lays color over an RGBA pixel, straight alpha. */
function over(rgba: Uint8Array, o: number, value: number, alpha: number) {
  if (alpha <= 0) return;
  const below = rgba[o + 3] / 255;
  const a = alpha + below * (1 - alpha);
  const mix = (c: number) => (value * alpha + c * below * (1 - alpha)) / a;
  rgba[o] = mix(rgba[o]);
  rgba[o + 1] = mix(rgba[o + 1]);
  rgba[o + 2] = mix(rgba[o + 2]);
  rgba[o + 3] = a * 255;
}

/** Shapes drawn white in a black outline, as desktops draw hands over links and drags. */
const light: ReadonlySet<Shape> = new Set(["hand", "grab"]);

/**
 * Draws a pointer into a square tile with its hotspot at (hx, hy), height
 * pixels tall, over a soft shadow: a black body in a white outline, or a
 * light shape's white in black. Edges are smoothed from the distance to the
 * shape.
 */
export function drawPointer(rgba: Uint8Array, size: number, shape: Shape, hx: number, hy: number, height: number) {
  const { parts, hotspot } = designs[shape];
  const [edge, body] = light.has(shape) ? [0, 255] : [255, 0];
  const unit = height / 17.6,
    outline = Math.max(1, unit * 0.7),
    blur = unit * 1.6,
    drop = unit * 0.7;
  const [[left, right], [top, bottom]] = extents[shape];
  const pad = outline + blur + drop + 1;
  const x0 = Math.max(0, Math.floor(hx + (left - hotspot[0]) * unit - pad));
  const x1 = Math.min(size - 1, Math.ceil(hx + (right - hotspot[0]) * unit + pad));
  const y0 = Math.max(0, Math.floor(hy + (top - hotspot[1]) * unit - pad));
  const y1 = Math.min(size - 1, Math.ceil(hy + (bottom - hotspot[1]) * unit + pad));
  const distance = (px: number, py: number) => {
    const [ux, uy] = [(px - hx) / unit + hotspot[0], (py - hy) / unit + hotspot[1]];
    let d = Infinity;
    for (const part of parts) d = Math.min(d, signed(ux, uy, part));
    return d * unit;
  };
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const [cx, cy] = [x + 0.5, y + 0.5];
      const d = distance(cx, cy);
      const shadow = distance(cx, cy - drop) - outline;
      const o = (y * size + x) * 4;
      over(rgba, o, 0, 0.3 * clamp(1 - shadow / blur));
      over(rgba, o, edge, clamp(0.5 - (d - outline)));
      over(rgba, o, body, clamp(0.5 - d));
    }
}

/** Draws a press's ring around (cx, cy): white with a soft dark edge, at radius and alpha. */
export function drawRing(
  rgba: Uint8Array,
  size: number,
  cx: number,
  cy: number,
  radius: number,
  width: number,
  alpha: number,
) {
  const reach = radius + width + 2;
  for (let y = Math.max(0, Math.floor(cy - reach)); y <= Math.min(size - 1, Math.ceil(cy + reach)); y++)
    for (let x = Math.max(0, Math.floor(cx - reach)); x <= Math.min(size - 1, Math.ceil(cx + reach)); x++) {
      const d = Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - radius);
      const o = (y * size + x) * 4;
      over(rgba, o, 0, alpha * 0.35 * clamp(0.5 - (d - width / 2 - 1)));
      over(rgba, o, 255, alpha * clamp(0.5 - (d - width / 2)));
    }
}

/** The drawn pointer for a video: where each frame's square tile sits, and the tile, drawn on demand. */
export interface Pointer extends Frames {
  size: number;
  x: number[];
  y: number[];
}

/** What one frame of the pointer shows, for drawing its tile. */
interface Look {
  shape: Shape;
  /** The hotspot's place in the tile, its height, and its rings as [x, y, progress]. */
  hx: number;
  hy: number;
  height: number;
  rings: [number, number, number][];
}

/**
 * A value per frame as an ffmpeg expression of the frame's time t: a
 * balanced tree of if(lt(t,edge),…) over the runs where it holds, each run
 * starting half a frame before its first frame. FFmpeg 9 refuses a flat
 * sum of runs as nested too deep; a tree nests log(runs) deep. Not sendcmd:
 * its commands reach an overlay a few frames early, and its n counts from 1.
 */
export function perFrame(values: number[], fps = FPS): string {
  const runs: [number, number][] = [];
  values.forEach((value, frame) => {
    if (runs.at(-1)?.[1] !== value) runs.push([frame, value]);
  });
  if (!runs.length) return "0";
  const edge = (frame: number) => ((frame - 0.5) / fps).toFixed(5);
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return String(runs[lo][1]);
    const mid = (lo + hi + 1) >> 1;
    return `if(lt(t,${edge(runs[mid][0])}),${tree(lo, mid - 1)},${tree(mid, hi)})`;
  };
  return tree(0, runs.length - 1);
}

/**
 * The pointer for each frame shown at times (ms since the epoch), scale times
 * the window's pixels, each frame played at its speed in speeds (1 if
 * missing). It keeps a steady natural size while moving (unless options.grow
 * requests emphasis), dips subtly on a press, and each press leaves a ring
 * that spreads and fades at the video's pace. Tiles are drawn when asked for,
 * and a tile that looks like the last one is reused.
 */
export function pointerTiles(
  take: Take,
  times: number[],
  scale: number,
  cellHeight: number,
  fps = FPS,
  speeds: number[] = [],
  options?: { grow?: number },
): Pointer {
  const height = cellHeight * 1.3 * scale,
    grown = Math.max(1, options?.grow ?? 1),
    reach = height * 0.6;
  const size = 2 * Math.ceil(height * grown + reach + 8);
  const lag = take.pointerLag ?? 0;
  const shapeLag = Math.round(lag * 0.4);
  const shift = <T extends { t: number }>(events: T[], offset: number): T[] =>
    [...events].map(e => (offset > 0 && e.t >= take.from ? { ...e, t: e.t + offset } : e)).sort((a, b) => a.t - b.t);
  const pointer = shift(take.pointer, lag);
  const shapes = shift(take.shapes, shapeLag);
  // The wheel's buttons don't show a press.
  const presses = pointer.filter(e => e.action === "press");
  const { pace, frameMs, clock, sampleTimes, clockAt } = buildClock(times, fps, speeds);
  const pressed = presses.map(press => clockAt(press.t));
  const looks: (Look | null)[] = [];
  const [x, y]: [number[], number[]] = [[], []];
  let grow = 1,
    last: [number, number] | null = null;
  times.forEach((_t, i) => {
    const st = sampleTimes[i];
    const at = positionAt(pointer, st);
    if (!at) {
      looks.push(null);
      x.push(-10000);
      y.push(-10000);
      return;
    }
    const [px, py] = [at[0] * scale, at[1] * scale];
    // Motion only between frames next to each other in time, a speed-up's
    // stride apart at most; a cut is not a move. Normalized by video time so
    // growth is consistent across frame rates and speed-ups.
    const next = i > 0 && st > sampleTimes[i - 1] && st - sampleTimes[i - 1] < (Math.ceil(pace(i)) * 1000) / fps + 2;
    const videoDt = i > 0 ? Math.max(1, clock[i] - clock[i - 1]) : frameMs;
    const speed = next && last ? Math.hypot(px - last[0], py - last[1]) / height / (videoDt / 1000) : 0;
    last = [px, py];
    const alpha = 1 - Math.exp(-videoDt / 85);
    grow += (1 + (grown - 1) * clamp(speed / 16) - grow) * alpha;
    let zoom = grow;
    const [cx, cy] = [Math.round(px), Math.round(py)];
    const rings: [number, number, number][] = [];
    for (const [k, press] of presses.entries()) {
      const since = clock[i] - pressed[k];
      if (since < 0 || since > 450) continue;
      if (since < 180) zoom *= 1 - 0.06 * Math.sin((Math.PI * since) / 180);
      rings.push([press.x * scale - cx + size / 2, press.y * scale - cy + size / 2, since / 450]);
    }
    looks.push({
      shape: shapeAt(shapes, st),
      hx: px - cx + size / 2,
      hy: py - cy + size / 2,
      height: height * zoom,
      rings,
    });
    x.push(cx - size / 2);
    y.push(cy - size / 2);
  });
  const blank = new Uint8Array(size * size * 4);
  let previous: { key: string; tile: Uint8Array } | null = null;
  const frame = (i: number) => {
    const look = looks[i];
    if (!look) return blank;
    const key = JSON.stringify(look, (_, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v));
    if (previous?.key === key) return previous.tile;
    const tile = new Uint8Array(size * size * 4);
    for (const [rx, ry, k] of look.rings) {
      const spread = 1 - (1 - k) ** 3;
      drawRing(tile, size, rx, ry, reach * (0.35 + 0.65 * spread), Math.max(2, scale * 2.5), 0.9 * (1 - k) ** 1.5);
    }
    drawPointer(tile, size, look.shape, look.hx, look.hy, look.height);
    previous = { key, tile };
    return tile;
  };
  return { size, x, y, count: times.length, frame };
}

/** Points along an ellipse around (cx, cy), between two angles in degrees clockwise from 3 o'clock. */
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number): Point[] {
  const steps = Math.ceil(Math.abs(to - from) / 12);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}

const six: Point[][] = [arc(3, 7, 3, 3, 0, 360), arc(5, 7, 5, 7, 180, 262)];

/** The badge's figures as lines through points, in units where a figure is 10 tall. */
const figures: Record<string, { width: number; lines: Point[][] }> = {
  "0": { width: 6, lines: [arc(3, 5, 3, 5, 0, 360)] },
  "1": {
    width: 2.6,
    lines: [
      [
        [0, 2.2],
        [2.6, 0],
        [2.6, 10],
      ],
    ],
  },
  "2": {
    width: 6,
    lines: [[...arc(3, 3, 3, 3, 195, 400), [0, 10], [6, 10]]],
  },
  "3": {
    width: 6,
    lines: [
      [...arc(2.95, 2.5, 2.75, 2.5, 205, 450), [2.2, 5]],
      [[2.2, 5], ...arc(3, 7.5, 3, 2.5, 270, 515)],
    ],
  },
  "4": {
    width: 6,
    lines: [
      [
        [4.5, 10],
        [4.5, 0],
        [0, 7],
        [6, 7],
      ],
    ],
  },
  "5": {
    width: 6,
    lines: [[[5.6, 0], [0.9, 0], [0.5, 4.7], ...arc(3, 6.75, 3, 3.25, 232, 512)]],
  },
  "6": { width: 6, lines: six },
  "7": {
    width: 6,
    lines: [
      [
        [0, 0],
        [6, 0],
        [1.8, 10],
      ],
    ],
  },
  "8": { width: 6, lines: [arc(3, 2.45, 2.65, 2.45, 0, 360), arc(3, 7.45, 3, 2.55, 0, 360)] },
  "9": { width: 6, lines: six.map(line => line.map(([x, y]): Point => [6 - x, 10 - y])) },
  ".": { width: 0, lines: [[[0, 10]]] },
  ":": { width: 0, lines: [[[0, 2.8]], [[0, 7.2]]] },
  "+": {
    width: 5,
    lines: [
      [
        [0, 5],
        [5, 5],
      ],
      [
        [2.5, 2.5],
        [2.5, 7.5],
      ],
    ],
  },
  "×": {
    width: 5,
    lines: [
      [
        [0, 2.6],
        [5, 7.6],
      ],
      [
        [5, 2.6],
        [0, 7.6],
      ],
    ],
  },
};

/**
 * Text in the badge's figures, cap pixels tall in strokes stroke wide, from
 * (x, top): its parts and width. Digits are tabular, so a count keeps its width.
 */
export function typeset(
  text: string,
  x: number,
  top: number,
  cap: number,
  stroke: number,
): { parts: Part[]; width: number } {
  const [unit, r, gap] = [(cap - stroke) / 10, stroke / 2, cap * 0.16];
  const parts: Part[] = [];
  let at = x;
  for (const char of text) {
    const figure = figures[char];
    if (!figure) throw Error(`the badge has no figure for ${char}`);
    const width = /\d/.test(char) ? figures["0"].width : figure.width;
    const indent = (width - figure.width) / 2;
    for (const line of figure.lines) {
      const points = line.map(([fx, fy]): Point => [at + r + (indent + fx) * unit, top + r + fy * unit]);
      if (points.length === 1) parts.push({ from: points[0], to: points[0], r });
      for (let i = 1; i < points.length; i++) parts.push({ from: points[i - 1], to: points[i], r });
    }
    at += width * unit + stroke + gap;
  }
  return { parts, width: at - gap - x };
}

/** Paints parts over an RGBA picture width pixels wide in one gray at alpha, smoothed at their edges, and only inside clip. */
function paint(rgba: Uint8Array, width: number, parts: Part[], value: number, alpha: number, clip?: Part) {
  const height = rgba.length / 4 / width;
  // The pixels near a part, as [x0, x1, y0, y1] within the picture.
  const near = (parts: Part[]) => {
    const [[left, right], [top, bottom]] = bounds(parts);
    return [Math.max(0, Math.floor(left) - 1), Math.min(width - 1, Math.ceil(right))].concat([
      Math.max(0, Math.floor(top) - 1),
      Math.min(height - 1, Math.ceil(bottom)),
    ]);
  };
  const [x0, x1, y0, y1] = near(parts);
  if (x1 < x0 || y1 < y0) return;
  // How much the parts together cover each pixel: the most any one does, each
  // measured only near itself, as a figure is many short strokes.
  const across = x1 - x0 + 1;
  const cover = new Float64Array(across * (y1 - y0 + 1));
  for (const part of parts) {
    const [l, r, t, b] = near([part]);
    for (let y = t; y <= b; y++)
      for (let x = l; x <= r; x++) {
        const o = (y - y0) * across + x - x0;
        cover[o] = Math.max(cover[o], clamp(0.5 - signed(x + 0.5, y + 0.5, part)));
      }
  }
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const c = cover[(y - y0) * across + x - x0];
      if (!c) continue;
      const inside = clip ? clamp(0.5 - signed(x + 0.5, y + 0.5, clip)) : 1;
      over(rgba, (y * width + x) * 4, value, alpha * inside * c);
    }
}

/** Wall-clock time as +m:ss, or +h:mm:ss from an hour on. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `+${h}:${two(m)}:${two(s % 60)}` : `+${m}:${two(s % 60)}`;
}

/** A visual highlight overlay: a picture per frame, laid over the video at (x[i], y[i]). */
export interface HighlightLayer extends Layer {
  x: number[];
  y: number[];
}

/** Signed distance to a rounded rectangle [x0, y0, x1, y1] with corner radius r. */
function roundedBox(px: number, py: number, x0: number, y0: number, x1: number, y1: number, r: number): number {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const [hx, hy] = [Math.max(0, (x1 - x0) / 2 - r), Math.max(0, (y1 - y0) / 2 - r)];
  const [qx, qy] = [Math.abs(px - cx) - hx, Math.abs(py - cy) - hy];
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Lays RGB color over an RGBA pixel, straight alpha. */
function overRgb(rgba: Uint8Array, o: number, [r, g, b]: [number, number, number], alpha: number) {
  if (alpha <= 0) return;
  const below = rgba[o + 3] / 255;
  const a = alpha + below * (1 - alpha);
  const mix = (v: number, c: number) => (v * alpha + c * below * (1 - alpha)) / a;
  rgba[o] = mix(r, rgba[o]);
  rgba[o + 1] = mix(g, rgba[o + 1]);
  rgba[o + 2] = mix(b, rgba[o + 2]);
  rgba[o + 3] = a * 255;
}

/** Rasterized text bitmap (RGBA straight alpha). */
interface TextBitmap {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const TEXT_CACHE_MAX = 128;
const textCache = new Map<string, TextBitmap | null>();
const cacheText = (key: string, value: TextBitmap | null) => {
  if (textCache.size >= TEXT_CACHE_MAX) textCache.delete(textCache.keys().next().value!);
  textCache.set(key, value);
  return value;
};
let magickChecked = false;
let hasMagick = false;
let systemFont: string | null = null;

/** Compact 5x7 fallback glyphs for printable ASCII + common symbols when ImageMagick isn't installed. */
const FALLBACK_FONT: Record<string, readonly number[]> = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  "!": [4, 4, 4, 4, 4, 0, 4],
  '"': [10, 10, 0, 0, 0, 0, 0],
  "#": [10, 31, 10, 10, 31, 10, 0],
  $: [4, 15, 20, 14, 5, 30, 4],
  "%": [25, 26, 4, 4, 11, 19, 0],
  "&": [12, 18, 20, 8, 21, 18, 13],
  "'": [4, 4, 0, 0, 0, 0, 0],
  "(": [2, 4, 8, 8, 8, 4, 2],
  ")": [8, 4, 2, 2, 2, 4, 8],
  "*": [0, 4, 21, 14, 21, 4, 0],
  "+": [0, 4, 4, 31, 4, 4, 0],
  ",": [0, 0, 0, 0, 0, 4, 8],
  "-": [0, 0, 0, 31, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 12, 12],
  "/": [1, 2, 2, 4, 8, 8, 16],
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 6, 8, 16, 31],
  "3": [30, 1, 1, 14, 1, 1, 30],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  ":": [0, 4, 4, 0, 4, 4, 0],
  ";": [0, 4, 4, 0, 4, 4, 8],
  "<": [2, 4, 8, 16, 8, 4, 2],
  "=": [0, 0, 31, 0, 31, 0, 0],
  ">": [8, 4, 2, 1, 2, 4, 8],
  "?": [14, 17, 1, 2, 4, 0, 4],
  "@": [14, 17, 23, 21, 23, 16, 14],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 19, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  "[": [14, 8, 8, 8, 8, 8, 14],
  "\\": [16, 8, 8, 4, 2, 2, 1],
  "]": [14, 2, 2, 2, 2, 2, 14],
  "^": [4, 10, 17, 0, 0, 0, 0],
  _: [0, 0, 0, 0, 0, 0, 31],
  "`": [8, 4, 0, 0, 0, 0, 0],
  a: [0, 0, 14, 1, 15, 17, 15],
  b: [16, 16, 30, 17, 17, 17, 30],
  c: [0, 0, 14, 16, 16, 17, 14],
  d: [1, 1, 15, 17, 17, 17, 15],
  e: [0, 0, 14, 17, 31, 16, 14],
  f: [6, 8, 28, 8, 8, 8, 8],
  g: [0, 0, 15, 17, 15, 1, 14],
  h: [16, 16, 30, 17, 17, 17, 17],
  i: [4, 0, 12, 4, 4, 4, 14],
  j: [2, 0, 6, 2, 2, 18, 12],
  k: [16, 16, 18, 20, 24, 20, 18],
  l: [12, 4, 4, 4, 4, 4, 14],
  m: [0, 0, 26, 21, 21, 21, 17],
  n: [0, 0, 30, 17, 17, 17, 17],
  o: [0, 0, 14, 17, 17, 17, 14],
  p: [0, 0, 30, 17, 30, 16, 16],
  q: [0, 0, 15, 17, 15, 1, 1],
  r: [0, 0, 22, 24, 16, 16, 16],
  s: [0, 0, 15, 16, 14, 1, 30],
  t: [8, 8, 28, 8, 8, 9, 6],
  u: [0, 0, 17, 17, 17, 17, 15],
  v: [0, 0, 17, 17, 17, 10, 4],
  w: [0, 0, 17, 17, 21, 21, 10],
  x: [0, 0, 17, 10, 4, 10, 17],
  y: [0, 0, 17, 17, 15, 1, 14],
  z: [0, 0, 31, 2, 4, 8, 31],
  "{": [6, 8, 8, 16, 8, 8, 6],
  "|": [4, 4, 4, 4, 4, 4, 4],
  "}": [12, 2, 2, 1, 2, 2, 12],
  "~": [0, 0, 10, 21, 0, 0, 0],
  "·": [0, 0, 0, 4, 0, 0, 0],
  "–": [0, 0, 0, 31, 0, 0, 0],
  "—": [0, 0, 0, 31, 0, 0, 0],
  "→": [0, 4, 2, 31, 2, 4, 0],
  "▾": [0, 0, 31, 14, 4, 0, 0],
  "▸": [0, 8, 12, 14, 12, 8, 0],
  "…": [0, 0, 0, 0, 0, 21, 0],
};

function parseHexColor(color: string): palette.Rgb {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : palette.colors.strong;
}

/** Pure-TS fallback bitmap text rasterizer so spot labels remain readable without ImageMagick. */
export function rasterizeFallbackText(
  text: string,
  color: string,
  pointSize: number,
  bold: boolean,
  maxWidth: number,
): TextBitmap {
  const rgb = parseHexColor(color);
  const cell = Math.max(1, Math.round(pointSize / 7));
  const charW = 6 * cell;
  const lineH = 9 * cell;
  const maxCols = maxWidth > 0 ? Math.max(1, Math.floor(maxWidth / charW)) : Infinity;
  const lines: string[][] = [];
  for (const raw of text.split("\n")) {
    let cur: string[] = [];
    const pushWord = (chars: string[]) => {
      for (let i = 0; i < chars.length; i += maxCols) {
        const chunk = chars.slice(i, i + maxCols);
        if (i + maxCols < chars.length) lines.push(chunk);
        else cur = chunk;
      }
    };
    for (const word of raw.split(/\s+/)) {
      if (!word) continue;
      const chars = [...word];
      if (!cur.length) {
        pushWord(chars);
      } else if (cur.length + 1 + chars.length <= maxCols) {
        cur.push(" ", ...chars);
      } else {
        lines.push(cur);
        cur = [];
        pushWord(chars);
      }
    }
    if (cur.length || !lines.length) lines.push(cur);
  }
  const width = Math.max(1, Math.max(0, ...lines.map(l => l.length)) * charW);
  const height = Math.max(1, lines.length * lineH);
  const rgba = new Uint8Array(width * height * 4);
  const extra = bold ? Math.max(1, Math.floor(cell * 0.35)) : 0;
  lines.forEach((line, li) => {
    const oy = li * lineH + cell;
    for (let ci = 0; ci < line.length; ci++) {
      const ch = line[ci];
      const rows = FALLBACK_FONT[ch] ?? FALLBACK_FONT[ch.toUpperCase()] ?? FALLBACK_FONT["?"];
      const ox = ci * charW;
      for (let gy = 0; gy < 7; gy++) {
        const bits = rows[gy];
        for (let gx = 0; gx < 5; gx++) {
          if (!((bits >> (4 - gx)) & 1)) continue;
          const x0 = ox + gx * cell;
          const y0 = oy + gy * cell;
          const x1 = Math.min(width, x0 + cell + extra);
          const y1 = Math.min(height, y0 + cell);
          for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
              const o = (py * width + px) * 4;
              rgba[o] = rgb[0];
              rgba[o + 1] = rgb[1];
              rgba[o + 2] = rgb[2];
              rgba[o + 3] = 255;
            }
          }
        }
      }
    }
  });
  return { width, height, rgba };
}

/** Rasterizes text into a cached RGBA bitmap via ImageMagick (`magick`), falling back to built-in glyphs if absent. */
function rasterizeText(
  text: string,
  color: string,
  pointSize: number,
  bold: boolean,
  maxWidth: number,
): TextBitmap | null {
  if (!text) return null;
  if (!magickChecked) {
    magickChecked = true;
    hasMagick = Boolean(Bun.which("magick"));
    if (existsSync("/System/Library/Fonts/SFNS.ttf")) systemFont = "/System/Library/Fonts/SFNS.ttf";
  }
  const key = `${text}\0${color}\0${pointSize}\0${bold ? 1 : 0}\0${maxWidth}\0${hasMagick ? 1 : 0}`;
  if (textCache.has(key)) return textCache.get(key)!;
  if (!hasMagick) return cacheText(key, rasterizeFallbackText(text, color, pointSize, bold, maxWidth));
  // Escape ImageMagick % format escapes and leading @ file references.
  const safe = text.replaceAll("%", "%%").replace(/^@/, "\\@");
  const strokeArgs = bold ? ["-stroke", color, "-strokewidth", Math.max(0.4, pointSize * 0.028).toFixed(2)] : [];
  const fontArgs = systemFont ? ["-font", systemFont] : [];
  const run = (source: string[]): TextBitmap | null => {
    const p = Bun.spawnSync([
      "magick",
      "-background",
      "none",
      "-fill",
      color,
      ...strokeArgs,
      ...fontArgs,
      "-pointsize",
      String(pointSize),
      ...source,
      "-format",
      "%wx%h",
      "-write",
      "info:fd:2",
      "-depth",
      "8",
      "rgba:-",
    ]);
    if (p.exitCode !== 0) return null;
    const match = /^(\d+)x(\d+)$/.exec(p.stderr.toString().trim());
    if (!match) return null;
    const [width, height] = [Number(match[1]), Number(match[2])];
    const rgba = new Uint8Array(p.stdout);
    if (rgba.length !== width * height * 4) return null;
    return { width, height, rgba };
  };
  let bmp = run([`label:${safe}`]);
  if (bmp && maxWidth > 0 && bmp.width > maxWidth) {
    bmp = run(["-size", `${maxWidth}x`, `caption:${safe}`]) ?? bmp;
  }
  return cacheText(key, bmp ?? rasterizeFallbackText(text, color, pointSize, bold, maxWidth));
}

/** Alpha-blits an RGBA bitmap onto dst at integer pixel offset (dx, dy). */
function blitRgba(dst: Uint8Array, dstW: number, dstH: number, src: TextBitmap, dx: number, dy: number) {
  const x0 = Math.max(0, dx);
  const y0 = Math.max(0, dy);
  const x1 = Math.min(dstW, dx + src.width);
  const y1 = Math.min(dstH, dy + src.height);
  for (let y = y0; y < y1; y++) {
    const sy = y - dy;
    for (let x = x0; x < x1; x++) {
      const so = (sy * src.width + (x - dx)) * 4;
      const a = src.rgba[so + 3] / 255;
      if (a <= 0) continue;
      overRgb(dst, (y * dstW + x) * 4, [src.rgba[so], src.rgba[so + 1], src.rgba[so + 2]], a);
    }
  }
}

/** Draws a crisp anti-aliased horizontal or vertical rail segment between (x0, y0) and (x1, y1). */
function drawRailSegment(
  rgba: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  color: [number, number, number],
  alpha = 0.95,
) {
  const half = thickness / 2;
  const pad = Math.ceil(half + 1.5);
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + pad));
  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const d = segmentDistance(px + 0.5, py + 0.5, [x0, y0], [x1, y1]);
      const cov = clamp(0.5 - (d - half));
      if (cov > 0) overRgb(rgba, (py * w + px) * 4, color, alpha * cov);
    }
  }
}

/** Draws a small crisp filled dot at (cx, cy). */
function drawDot(
  rgba: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  color: [number, number, number],
  alpha = 1,
) {
  const pad = Math.ceil(radius + 1.5);
  const minX = Math.max(0, Math.floor(cx - pad));
  const maxX = Math.min(w - 1, Math.ceil(cx + pad));
  const minY = Math.max(0, Math.floor(cy - pad));
  const maxY = Math.min(h - 1, Math.ceil(cy + pad));
  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - radius;
      const cov = clamp(0.5 - d);
      if (cov > 0) overRgb(rgba, (py * w + px) * 4, color, alpha * cov);
    }
  }
}

/** Returns a highlight event's pixel boxes (supporting both boxes[] and legacy box). */
function eventBoxes(h: HighlightEvent): [number, number, number, number][] {
  if (h.boxes && h.boxes.length) return h.boxes;
  if (h.box) return [h.box];
  return [];
}

/** Scales an RGBA bitmap's alpha channel by alpha in [0, 1] without re-rasterizing SDFs or text. */
function scaleAlpha(base: Uint8Array, alpha: number): Uint8Array {
  if (alpha >= 0.995) return base;
  const out = new Uint8Array(base);
  const scaleInt = Math.round(alpha * 256);
  for (let i = 3; i < out.length; i += 4) out[i] = (out[i] * scaleInt) >> 8;
  return out;
}

/** Composites top (at topAlpha) over bottom (at bottomAlpha) during a spotlight crossfade. */
function blendLayers(bottom: Uint8Array, bottomAlpha: number, top: Uint8Array, topAlpha: number): Uint8Array {
  const out = new Uint8Array(bottom.length);
  for (let i = 0; i < out.length; i += 4) {
    const ba = (bottom[i + 3] / 255) * bottomAlpha;
    const ta = (top[i + 3] / 255) * topAlpha;
    const a = ta + ba * (1 - ta);
    if (a <= 0) continue;
    const inv = 1 / a;
    out[i] = (top[i] * ta + bottom[i] * ba * (1 - ta)) * inv;
    out[i + 1] = (top[i + 1] * ta + bottom[i + 1] * ba * (1 - ta)) * inv;
    out[i + 2] = (top[i + 2] * ta + bottom[i + 2] * ba * (1 - ta)) * inv;
    out[i + 3] = Math.round(a * 255);
  }
  return out;
}

/**
 * Builds per-frame video time (`clock`), pointer sample times (`sampleTimes`),
 * and a `clockAt(t)` lookup that accounts for speed-ups and closing holds.
 */
function buildClock(times: number[], fps: number, speeds: number[] = []) {
  // A frame's speed as it follows the one before: the faster of the two, so
  // the gap on leaving a speed-up counts at its pace.
  const pace = (i: number) => Math.max(speeds[i] ?? 1, speeds[i - 1] ?? 1);
  // Closing hold repeats the last kept timestamp: keep both the video clock
  // and pointer sampling time ticking there so any in-flight press ring,
  // pointerLag-delayed final move, or ending spotlight finishes cleanly.
  const closingHold = times.findIndex((t, i) => i > 0 && t === times.at(-1) && times[i - 1] < t);
  const frameMs = 1000 / fps;
  const clock: number[] = [];
  const sampleTimes: number[] = [];
  times.forEach((t, i) => {
    if (!i) {
      clock.push(t);
      sampleTimes.push(t);
    } else if (closingHold > 0 && i > closingHold && t === times[i - 1]) {
      clock.push(clock[i - 1] + frameMs);
      sampleTimes.push(sampleTimes[i - 1] + frameMs);
    } else {
      clock.push(clock[i - 1] + (t - times[i - 1]) / pace(i));
      sampleTimes.push(t);
    }
  });
  const holdStart = closingHold > 0 ? clock[closingHold] : (clock.at(-1) ?? 0);
  const lastTime = times.at(-1) ?? 0;
  const clockAt = (t: number) => {
    const j = times.findIndex(time => time >= t);
    if (j === -1) return holdStart + (t - lastTime);
    return j ? clock[j - 1] + (t - times[j - 1]) / pace(j) : clock[0] - (times[0] - t);
  };
  return { pace, frameMs, clock, sampleTimes, clockAt };
}

/**
 * Renders Corgi's spotlight + multi-ring + orthogonal rail + dark label card
 * overlay for each frame using palette tokens (`accent` rings/rails/title,
 * `bg` card, `strong` subtitle, and faded `bg` dim veil/shadow). Caches the
 * active crossfade pair's base bitmaps (at most 2) and scales alpha across fades.
 */
export function highlightTiles(
  highlights: HighlightEvent[],
  times: number[],
  scale: number,
  frameSize?: [number, number],
  fps = FPS,
  speeds: number[] = [],
): HighlightLayer | null {
  const valid = highlights.filter(h => eventBoxes(h).length > 0);
  if (!valid.length) return null;
  const accent = palette.colors.accent;
  const cardBg = palette.colors.bg;
  const dimRgb = palette.fade(palette.fade(palette.colors.bg));
  const shadowRgb = palette.fade(dimRgb);
  const dimAlpha = 0.55;
  const border = 1.5 * scale;
  const cardBorder = 1.25 * scale;
  const radius = 6 * scale;
  const cardRadius = 8 * scale;
  const glow = 6 * scale;
  const ringPad = Math.round(2 * scale);
  const wireW = 1.5 * scale;
  const dotR = 2.5 * scale;
  const margin = Math.round(16 * scale);
  const stubGap = Math.round(18 * scale);
  const branchGap = Math.round(22 * scale);
  const directGap = Math.round(34 * scale);
  const vGap = Math.round(26 * scale);
  const cardPadX = Math.round(18 * scale);
  const cardPadY = Math.round(13 * scale);
  const lineGap = Math.round(5 * scale);
  const shadowBlur = Math.round(10 * scale);
  const shadowDrop = Math.round(4 * scale);

  type Rect = { x0: number; y0: number; x1: number; y1: number };
  type Segment = [number, number, number, number];
  interface CardLayout {
    rect: Rect;
    titleBmp: TextBitmap | null;
    subBmp: TextBitmap | null;
    titleX: number;
    titleY: number;
    subX: number;
    subY: number;
  }
  interface SpanLayout {
    start: number;
    end: number;
    dim: boolean;
    rings: Rect[];
    card: CardLayout | null;
    rails: Segment[];
    dots: Point[];
  }

  const { clock, clockAt } = buildClock(times, fps, speeds);

  // Determine virtual video bounds when frameSize is omitted (legacy single-box callers).
  const allBoxes = valid.flatMap(eventBoxes);
  const videoW = frameSize?.[0] ?? Math.ceil(Math.max(...allBoxes.map(b => b[2])) * scale + 24 * scale);
  const videoH = frameSize?.[1] ?? Math.ceil(Math.max(...allBoxes.map(b => b[3])) * scale + 24 * scale);

  const spans: SpanLayout[] = valid.map(h => {
    const rings: Rect[] = eventBoxes(h).map(([x0, y0, x1, y1]) => {
      const lx0 = Math.max(2, Math.min(videoW - 2, Math.round(x0 * scale) - ringPad));
      const ly0 = Math.max(2, Math.min(videoH - 2, Math.round(y0 * scale) - ringPad));
      const lx1 = Math.max(lx0, Math.min(videoW - 2, Math.round(x1 * scale) + ringPad));
      const ly1 = Math.max(ly0, Math.min(videoH - 2, Math.round(y1 * scale) + ringPad));
      return { x0: lx0, y0: ly0, x1: lx1, y1: ly1 };
    });
    const minLeft = Math.min(...rings.map(r => r.x0));
    const maxRight = Math.max(...rings.map(r => r.x1));
    const minTop = Math.min(...rings.map(r => r.y0));
    const maxBottom = Math.max(...rings.map(r => r.y1));
    const midYs = rings.map(r => Math.round((r.y0 + r.y1) / 2));
    const avgMidY = Math.round((Math.min(...midYs) + Math.max(...midYs)) / 2);

    const rails: Segment[] = [];
    const dots: Point[] = [];
    let card: CardLayout | null = null;
    if (h.title || h.subtitle) {
      const rightGap = rings.length > 1 ? stubGap + branchGap : directGap;
      const roomRight = videoW - maxRight - rightGap - margin;
      const sideMode = roomRight >= Math.round(180 * scale);
      const maxTextW = sideMode
        ? Math.min(Math.round(460 * scale), Math.max(Math.round(160 * scale), roomRight - 2 * cardPadX))
        : Math.min(Math.round(620 * scale), Math.max(Math.round(180 * scale), videoW - 2 * margin - 2 * cardPadX));
      const titleBmp = h.title
        ? rasterizeText(h.title, rgbHex(palette.colors.accent), Math.round(18 * scale), true, maxTextW)
        : null;
      const subBmp = h.subtitle
        ? rasterizeText(h.subtitle, rgbHex(palette.colors.strong), Math.round(15.5 * scale), false, maxTextW)
        : null;
      const titleW = titleBmp?.width ?? 0;
      const titleH = titleBmp?.height ?? 0;
      const subW = subBmp?.width ?? 0;
      const subH = subBmp?.height ?? 0;
      const cardW = Math.min(
        videoW - 2 * margin,
        Math.max(Math.round(90 * scale), Math.max(titleW, subW) + 2 * cardPadX),
      );
      const cardH = Math.max(Math.round(34 * scale), titleH + (titleH && subH ? lineGap : 0) + subH + 2 * cardPadY);
      const snap = (v: number) => Math.round(v) + 0.5;

      if (sideMode && maxRight + rightGap + cardW + margin <= videoW) {
        // Case A: place card cleanly to the right with horizontal rail / multi-ring vertical bus.
        const cardLeft = maxRight + rightGap;
        const cardTop = Math.max(margin, Math.min(videoH - margin - cardH, Math.round(avgMidY - cardH / 2)));
        const rect: Rect = { x0: cardLeft, y0: cardTop, x1: cardLeft + cardW, y1: cardTop + cardH };
        const anchorY = snap(
          Math.max(rect.y0 + cardRadius + 4 * scale, Math.min(rect.y1 - cardRadius - 4 * scale, avgMidY)),
        );
        if (rings.length === 1) {
          const ry = snap(midYs[0]);
          const rx = snap(rings[0].x1);
          const cx = snap(rect.x0);
          if (Math.abs(ry - anchorY) <= 1.5) {
            rails.push([rx, ry, cx, ry]);
            dots.push([rx, ry], [cx, ry]);
          } else {
            const elbowX = snap((rx + cx) / 2);
            rails.push([rx, ry, elbowX, ry], [elbowX, ry, elbowX, anchorY], [elbowX, anchorY, cx, anchorY]);
            dots.push([rx, ry], [cx, anchorY]);
          }
        } else {
          const busX = snap(maxRight + stubGap);
          for (let k = 0; k < rings.length; k++) {
            const ry = snap(midYs[k]);
            const rx = snap(rings[k].x1);
            rails.push([rx, ry, busX, ry]);
            dots.push([rx, ry]);
          }
          const busMinY = Math.min(...midYs.map(snap), anchorY);
          const busMaxY = Math.max(...midYs.map(snap), anchorY);
          rails.push([busX, busMinY, busX, busMaxY]);
          const cx = snap(rect.x0);
          rails.push([busX, anchorY, cx, anchorY]);
          dots.push([cx, anchorY]);
        }
        card = {
          rect,
          titleBmp,
          subBmp,
          titleX: rect.x0 + cardPadX,
          titleY: rect.y0 + cardPadY,
          subX: rect.x0 + cardPadX,
          subY: rect.y0 + cardPadY + (titleH ? titleH + lineGap : 0),
        };
      } else {
        // Case B: wide box (no room on right) -> place card below (or above if near bottom), centered.
        const midX = Math.round((minLeft + maxRight) / 2);
        const cardLeft = Math.max(margin, Math.min(videoW - margin - cardW, Math.round(midX - cardW / 2)));
        const fitsBelow = maxBottom + vGap + cardH + margin <= videoH;
        const cardTop = fitsBelow ? maxBottom + vGap : Math.max(margin, minTop - vGap - cardH);
        const rect: Rect = { x0: cardLeft, y0: cardTop, x1: cardLeft + cardW, y1: cardTop + cardH };
        const anchorX = snap(
          Math.max(rect.x0 + cardRadius + 4 * scale, Math.min(rect.x1 - cardRadius - 4 * scale, midX)),
        );
        const cardEdgeY = snap(fitsBelow ? rect.y0 : rect.y1);
        if (rings.length === 1) {
          const boxEdgeY = snap(fitsBelow ? rings[0].y1 : rings[0].y0);
          const bx = snap(Math.round((rings[0].x0 + rings[0].x1) / 2));
          if (Math.abs(bx - anchorX) <= 1.5) {
            rails.push([anchorX, boxEdgeY, anchorX, cardEdgeY]);
            dots.push([anchorX, boxEdgeY], [anchorX, cardEdgeY]);
          } else {
            const elbowY = snap((boxEdgeY + cardEdgeY) / 2);
            rails.push(
              [bx, boxEdgeY, bx, elbowY],
              [bx, elbowY, anchorX, elbowY],
              [anchorX, elbowY, anchorX, cardEdgeY],
            );
            dots.push([bx, boxEdgeY], [anchorX, cardEdgeY]);
          }
        } else {
          const busY = snap(fitsBelow ? maxBottom + Math.round(vGap / 2) : minTop - Math.round(vGap / 2));
          const xs = rings.map(r => snap(Math.round((r.x0 + r.x1) / 2)));
          for (let k = 0; k < rings.length; k++) {
            const boxEdgeY = snap(fitsBelow ? rings[k].y1 : rings[k].y0);
            rails.push([xs[k], boxEdgeY, xs[k], busY]);
            dots.push([xs[k], boxEdgeY]);
          }
          rails.push([Math.min(...xs, anchorX), busY, Math.max(...xs, anchorX), busY]);
          rails.push([anchorX, busY, anchorX, cardEdgeY]);
          dots.push([anchorX, cardEdgeY]);
        }
        card = {
          rect,
          titleBmp,
          subBmp,
          titleX: rect.x0 + cardPadX,
          titleY: rect.y0 + cardPadY,
          subX: rect.x0 + cardPadX,
          subY: rect.y0 + cardPadY + (titleH ? titleH + lineGap : 0),
        };
      }
    }
    return { start: clockAt(h.t), end: clockAt(h.end), dim: Boolean(h.dim), rings, card, rails, dots };
  });

  // Full video canvas when any event dims the screen; tight bounding box otherwise.
  const anyDim = spans.some(s => s.dim);
  const pad = Math.ceil(Math.max(glow + border, shadowBlur + shadowDrop) + 4);
  let ox = 0;
  let oy = 0;
  let width = videoW;
  let height = videoH;
  if (!anyDim) {
    const rects = spans.flatMap(s => [...s.rings, ...(s.card ? [s.card.rect] : [])]);
    ox = Math.max(0, Math.min(...rects.map(r => r.x0)) - pad);
    oy = Math.max(0, Math.min(...rects.map(r => r.y0)) - pad);
    const ex = Math.min(videoW, Math.max(...rects.map(r => r.x1)) + pad);
    const ey = Math.min(videoH, Math.max(...rects.map(r => r.y1)) + pad);
    width = Math.max(1, ex - ox);
    height = Math.max(1, ey - oy);
  }

  /** Renders one span's full-opacity RGBA bitmap (2-entry LRU matches the max 2 crossfading spans). */
  const baseCache = new Map<SpanLayout, Uint8Array>();
  const renderBase = (span: SpanLayout): Uint8Array => {
    const hit = baseCache.get(span);
    if (hit) {
      baseCache.delete(span);
      baseCache.set(span, hit);
      return hit;
    }
    const rgba = new Uint8Array(width * height * 4);
    const rings = span.rings.map(r => ({ x0: r.x0 - ox, y0: r.y0 - oy, x1: r.x1 - ox, y1: r.y1 - oy }));
    const cardRect = span.card
      ? {
          x0: span.card.rect.x0 - ox,
          y0: span.card.rect.y0 - oy,
          x1: span.card.rect.x1 - ox,
          y1: span.card.rect.y1 - oy,
        }
      : null;

    // 1. Optional .sim-dim veil with crisp rounded cutouts around every ring and the card.
    if (span.dim) {
      const dimA = Math.round(dimAlpha * 255);
      const packed = dimRgb[0] | (dimRgb[1] << 8) | (dimRgb[2] << 16) | (dimA << 24);
      new Uint32Array(rgba.buffer).fill(packed);
      const cutouts: { rect: Rect; r: number }[] = [
        ...rings.map(rect => ({ rect, r: Math.min(radius, (rect.x1 - rect.x0) / 2, (rect.y1 - rect.y0) / 2) })),
        ...(cardRect
          ? [
              {
                rect: cardRect,
                r: Math.min(cardRadius, (cardRect.x1 - cardRect.x0) / 2, (cardRect.y1 - cardRect.y0) / 2),
              },
            ]
          : []),
      ];
      for (const { rect, r } of cutouts) {
        const px0 = Math.max(0, Math.floor(rect.x0 - 1));
        const px1 = Math.min(width - 1, Math.ceil(rect.x1 + 1));
        const py0 = Math.max(0, Math.floor(rect.y0 - 1));
        const py1 = Math.min(height - 1, Math.ceil(rect.y1 + 1));
        for (let py = py0; py <= py1; py++) {
          const inY = py > rect.y0 + r + 1 && py < rect.y1 - r - 1;
          for (let px = px0; px <= px1; px++) {
            const o = (py * width + px) * 4;
            if (inY && px > rect.x0 + r + 1 && px < rect.x1 - r - 1) {
              rgba[o + 3] = 0;
              continue;
            }
            const d = roundedBox(px + 0.5, py + 0.5, rect.x0, rect.y0, rect.x1, rect.y1, r);
            if (d < 0.5) rgba[o + 3] = Math.round(rgba[o + 3] * clamp(d + 0.5));
          }
        }
      }
    }

    // 2. Crisp #7bf1a8 rings with subtle interior tint and soft outer halo.
    const ringReach = Math.ceil(glow + border + 2);
    for (const rect of rings) {
      const r = Math.min(radius, (rect.x1 - rect.x0) / 2, (rect.y1 - rect.y0) / 2);
      const px0 = Math.max(0, Math.floor(rect.x0 - ringReach));
      const px1 = Math.min(width - 1, Math.ceil(rect.x1 + ringReach));
      const py0 = Math.max(0, Math.floor(rect.y0 - ringReach));
      const py1 = Math.min(height - 1, Math.ceil(rect.y1 + ringReach));
      for (let py = py0; py <= py1; py++) {
        const inY = py > rect.y0 + r + border + 2 && py < rect.y1 - r - border - 2;
        for (let px = px0; px <= px1; px++) {
          const o = (py * width + px) * 4;
          if (inY && px > rect.x0 + r + border + 2 && px < rect.x1 - r - border - 2) {
            overRgb(rgba, o, accent, 0.04);
            continue;
          }
          const d = roundedBox(px + 0.5, py + 0.5, rect.x0, rect.y0, rect.x1, rect.y1, r);
          if (d > glow + 1) continue;
          if (d < 0) overRgb(rgba, o, accent, 0.04 * clamp(0.5 - d));
          if (d > -border - 1) {
            const ring = clamp(0.5 - (Math.abs(d + border / 2) - border / 2));
            if (ring > 0) overRgb(rgba, o, accent, 0.95 * ring);
            if (d > 0) {
              const halo = clamp(1 - d / glow) ** 2;
              overRgb(rgba, o, accent, 0.18 * halo);
            }
          }
        }
      }
    }

    // 3. Orthogonal .sim-wire rails (drawn over dim veil).
    for (const [x0, y0, x1, y1] of span.rails)
      drawRailSegment(rgba, width, height, x0 - ox, y0 - oy, x1 - ox, y1 - oy, wireW, accent, 0.95);

    // 4. Clean dark Corgi label card (#1b1f27) with mint border, drop shadow and crisp text.
    if (span.card && cardRect) {
      const r = Math.min(cardRadius, (cardRect.x1 - cardRect.x0) / 2, (cardRect.y1 - cardRect.y0) / 2);
      const reach = Math.ceil(shadowBlur + shadowDrop + cardBorder + 2);
      const px0 = Math.max(0, Math.floor(cardRect.x0 - reach));
      const px1 = Math.min(width - 1, Math.ceil(cardRect.x1 + reach));
      const py0 = Math.max(0, Math.floor(cardRect.y0 - reach));
      const py1 = Math.min(height - 1, Math.ceil(cardRect.y1 + reach));
      for (let py = py0; py <= py1; py++) {
        const inY = py > cardRect.y0 + r + cardBorder + 2 && py < cardRect.y1 - r - cardBorder - 2;
        for (let px = px0; px <= px1; px++) {
          const o = (py * width + px) * 4;
          if (inY && px > cardRect.x0 + r + cardBorder + 2 && px < cardRect.x1 - r - cardBorder - 2) {
            overRgb(rgba, o, cardBg, 0.95);
            continue;
          }
          const ds = roundedBox(px + 0.5, py + 0.5 - shadowDrop, cardRect.x0, cardRect.y0, cardRect.x1, cardRect.y1, r);
          if (ds > 0 && ds < shadowBlur) {
            const sa = 0.42 * clamp(1 - ds / shadowBlur) ** 2;
            overRgb(rgba, o, shadowRgb, sa);
          }
          const d = roundedBox(px + 0.5, py + 0.5, cardRect.x0, cardRect.y0, cardRect.x1, cardRect.y1, r);
          if (d < 0.5) overRgb(rgba, o, cardBg, 0.95 * clamp(0.5 - d));
          if (d > -cardBorder - 1 && d < 1) {
            const edge = clamp(0.5 - (Math.abs(d + cardBorder / 2) - cardBorder / 2));
            if (edge > 0) overRgb(rgba, o, accent, 0.92 * edge);
          }
        }
      }
      if (span.card.titleBmp)
        blitRgba(rgba, width, height, span.card.titleBmp, span.card.titleX - ox, span.card.titleY - oy);
      if (span.card.subBmp) blitRgba(rgba, width, height, span.card.subBmp, span.card.subX - ox, span.card.subY - oy);
    }

    // 5. Crisp mint junction dots over both ring and card anchor edges.
    for (const [dx, dy] of span.dots) drawDot(rgba, width, height, dx - ox, dy - oy, dotR, accent, 1);
    if (baseCache.size >= 2) baseCache.delete(baseCache.keys().next().value!);
    baseCache.set(span, rgba);
    return rgba;
  };

  const fadeIn = 200;
  const fadeOut = 220;
  type Active = { idx: number; alpha: number };
  const looks: Active[][] = [];
  const [xs, ys]: [number[], number[]] = [[], []];
  for (let i = 0; i < times.length; i++) {
    const c = clock[i];
    const active: Active[] = [];
    for (let k = 0; k < spans.length; k++) {
      const span = spans[k];
      if (c < span.start || c > span.end + fadeOut) continue;
      const inK = clamp((c - span.start) / fadeIn);
      const outK = c > span.end ? 1 - clamp((c - span.end) / fadeOut) : 1;
      const alpha = Math.round((1 - (1 - inK) ** 3) * outK ** 2 * 100) / 100;
      if (alpha > 0.005) active.push({ idx: k, alpha });
    }
    // Keep at most the latest two overlapping spans (for clean crossfades).
    const kept = active.slice(-2);
    looks.push(kept);
    if (!kept.length) {
      xs.push(-10000);
      ys.push(-10000);
    } else {
      xs.push(ox);
      ys.push(oy);
    }
  }

  const blank = new Uint8Array(width * height * 4);
  let previous: { key: string; tile: Uint8Array } | null = null;
  const frame = (i: number) => {
    const active = looks[i];
    if (!active.length) return blank;
    const key = active.map(a => `${a.idx}@${a.alpha}`).join("+");
    if (previous?.key === key) return previous.tile;
    let tile: Uint8Array;
    if (active.length === 1) {
      tile = scaleAlpha(renderBase(spans[active[0].idx]), active[0].alpha);
    } else {
      const [prev, next] = active;
      tile = blendLayers(renderBase(spans[prev.idx]), prev.alpha, renderBase(spans[next.idx]), next.alpha);
    }
    previous = { key, tile };
    return tile;
  };
  return { width, height, x: xs, y: ys, count: times.length, frame };
}

/** A speed-up's badge: a picture per frame, laid over the video at (x, y[i]). */
export interface Badge extends Layer {
  x: number;
  y: number[];
}

/** Eases out past 1 and back, by about a tenth. */
function backOut(k: number): number {
  const [c1, c3] = [1.5, 2.5];
  return 1 + c3 * (k - 1) ** 3 + c1 * (k - 1) ** 2;
}

/** What a frame's badge shows: its run's card, texts, how far it sits from rest, and how opaque. */
interface BadgeLook {
  card: number;
  label: string;
  clock: string;
  shift: number;
  fade: number;
  swap?: Swap;
}

/** Texts a badge swaps out as its own swap in, laid out for card, and how far the swap has come, eased, from 0 to 1. */
interface Swap {
  card: number;
  label: string;
  clock: string;
  step: number;
  /** A new speed-up: every text swaps, even one that reads the same. */
  all: boolean;
}

/**
 * A speed-up's badge for each frame shown at times, each played at its
 * speed in speeds, in a video size pixels across whose cells are cell pixels
 * tall: a dark pill centered at the bottom or top, as places say, with
 * ×speed and the wall-clock time since the speed-up began. It rises in as a
 * run of sped-up frames starts and sinks away after it ends; a speed-up that
 * starts while it sinks swaps its texts in instead, as does a new speed.
 * Pictures are drawn when asked for, and a frame that looks like the last
 * reuses its one.
 */
export function badgeTiles(
  times: number[],
  speeds: number[],
  places: Place[],
  cell: number,
  [videoWidth, videoHeight]: [number, number],
  fps = FPS,
): Badge {
  // Frames it takes to rise in, and to sink away.
  const [intro, outro] = [Math.round(0.45 * fps), Math.round(0.3 * fps)];
  const tall = Math.round(cell * 2.4),
    cap = tall * 0.44,
    bold = cap * 0.15,
    thin = cap * 0.12,
    pad = tall * 0.38,
    gap = tall * 0.26,
    margin = Math.round(cell),
    travel = tall * 0.7,
    blur = tall * 0.22,
    drop = tall * 0.08;
  const label = (speed: number) => `×${speed}`;
  const measure = (text: string, stroke: number) => typeset(text, 0, 0, cap, stroke).width;
  // A card per edge it sits at in each sped-up run; its clock counts from the run's start.
  const cards = runsOf(speeds.map(speed => speed > 1))
    .filter(([, , fast]) => fast)
    .flatMap(([from, to]) =>
      runsOf(places.slice(from, to + 1)).map(([a, b, place]) => {
        [a, b] = [from + a, from + b];
        const slot = Math.max(...speeds.slice(a, b + 1).map(speed => measure(label(speed), bold)));
        const clock = measure(elapsed(times[b] - times[from]), thin);
        return { a, b, from, place, slot, clock, across: 2 * pad + slot + 2 * gap + clock };
      }),
    );
  const width = Math.ceil(Math.max(0, ...cards.map(card => card.across)) + 2 * blur + 4);
  const height = 2 * Math.ceil(tall / 2 + travel + blur + drop + 2);
  const rest = { top: margin + tall / 2, bottom: videoHeight - margin - tall / 2 };
  const looks: (BadgeLook | null)[] = times.map(() => null);
  const y = times.map(() => Math.round(rest.bottom - height / 2));
  // Frames a swap of the badge's texts takes.
  const swapping = Math.round(0.3 * fps);
  // The card last drawn, whose badge may still be sinking away, and the frame its rise began.
  let last: { k: number; b: number; rose: number } | null = null;
  for (const [k, card] of cards.entries()) {
    const away = card.place === "bottom" ? travel : -travel;
    const at = Math.round(rest[card.place] - height / 2);
    const texts = (i: number) => ({ label: label(speeds[i]), clock: elapsed(times[i] - times[card.from]) });
    // Begun while the last sinks away: at the other edge it rises in once
    // that has gone. At the same edge the badge stays up: within one
    // speed-up it carries on, and a new one swaps its texts in over the gap.
    const prior = last && cards[last.k];
    const follows: boolean = last !== null && card.a < last.b + outro;
    const here: boolean = follows && prior?.place === card.place;
    const begin = follows && !here ? last!.b + outro : card.a;
    if (begin > card.b) continue;
    // Staying up, it carries on rising from where the last left off.
    const rose: number = here ? last!.rose : begin;
    const risen = (i: number) => {
      const step = clamp((i - rose + 1) / intro);
      return { shift: away * (1 - backOut(step)), fade: 1 - (1 - clamp(step / 0.7)) ** 3 };
    };
    // Sinking away starts from wherever it had risen to.
    const sunk = (step: number) => {
      const from = risen(card.b);
      return { shift: from.shift + (away - from.shift) * step ** 2, fade: from.fade * (1 - step ** 1.5) };
    };
    let swap = (_i: number): Swap | undefined => undefined;
    if (last !== null && here) {
      const [end, was] = [last.b, looks[last.b]!];
      const carries = prior?.from === card.from;
      const span = Math.max(swapping, card.a - end);
      if (!carries)
        swap = i => (i - end < span ? { ...was, card: was.card, step: ease((i - end) / span), all: true } : undefined);
      for (let i = end + 1; i < card.a; i++) {
        looks[i] = { card: k, ...texts(carries ? i : card.a), ...risen(i), swap: swap(i) };
        y[i] = at;
      }
    }
    // The label rolls on a reel: each new speed adds one below, and the
    // reel eases down to it from where it was and at the pace it had, so a
    // change mid-roll carries on from what shows. It finishes rolling while
    // the badge sinks away.
    const through = Math.min(times.length - 1, card.b + outro - 1);
    const reel = [label(speeds[card.a])];
    const roll: number[] = [];
    let [from, pace, to, since] = [0, 0, 0, card.a];
    for (let i = card.a; i <= through; i++) {
      if (i > card.a && i <= card.b && speeds[i] !== speeds[i - 1]) {
        [from, pace] = [roll.at(-1)!, roll.at(-1)! - (roll.at(-2) ?? 0)];
        [to, since] = [reel.push(label(speeds[i])) - 1, i];
      }
      // A cubic from where it was, at its pace, to rest at the new label.
      const u = clamp((i - since + 1) / swapping);
      const [carry, settle] = [u - 2 * u ** 2 + u ** 3, 3 * u ** 2 - 2 * u ** 3];
      roll.push(u >= 1 ? to : from + pace * swapping * carry + (to - from) * settle);
    }
    for (let i = begin; i <= through; i++) {
      const inside = i <= card.b;
      const now = texts(Math.min(i, card.b));
      const place = roll[i - card.a];
      const [shown, part] = [Math.floor(place), place % 1];
      const relabel = part > 0 ? { ...now, card: k, label: reel[shown], step: part, all: false } : undefined;
      looks[i] = {
        card: k,
        ...now,
        label: reel[part > 0 ? shown + 1 : shown],
        ...(inside ? risen(i) : sunk((i - card.b) / outro)),
        swap: (inside ? swap(i) : undefined) ?? relabel,
      };
      y[i] = at;
    }
    last = { k, b: card.b, rose };
  }
  const blank = new Uint8Array(width * height * 4);
  const draw = (look: BadgeLook) => {
    const rgba = new Uint8Array(width * height * 4);
    const { swap } = look;
    // A swap eases the pill from the old texts' size to the new ones'.
    const e = swap?.step ?? 1;
    const [now, was] = [cards[look.card], cards[swap?.card ?? look.card]];
    const [across, slot] = [was.across + (now.across - was.across) * e, was.slot + (now.slot - was.slot) * e];
    const [cx, cy, r] = [width / 2, height / 2 + look.shift, tall / 2];
    const [left, right] = [cx - across / 2, cx + across / 2];
    const pill = (dy: number): Part => ({ from: [left + r, cy + dy], to: [right - r, cy + dy], r });
    const shadow = pill(drop);
    for (let py = Math.max(0, Math.floor(cy + drop - r - blur)); py < Math.min(height, cy + drop + r + blur); py++)
      for (let px = Math.max(0, Math.floor(left - blur)); px < Math.min(width, right + blur); px++) {
        const d = signed(px + 0.5, py + 0.5, shadow);
        over(rgba, (py * width + px) * 4, 0, 0.45 * look.fade * clamp(0.5 - d / (2 * blur)) ** 2);
      }
    const body = pill(0),
      line = Math.max(1, tall * 0.012);
    for (let py = Math.max(0, Math.floor(cy - r - 1)); py < Math.min(height, cy + r + 1); py++)
      for (let px = Math.max(0, Math.floor(left - 1)); px < Math.min(width, right + 1); px++) {
        const d = signed(px + 0.5, py + 0.5, body);
        const cover = clamp(0.5 - d);
        if (!cover) continue;
        const o = (py * width + px) * 4;
        // A little lighter at the top, and a hairline inside the edge.
        over(rgba, o, 38 - 26 * clamp((py + 0.5 - (cy - r)) / tall), 0.9 * look.fade * cover);
        over(rgba, o, 255, 0.16 * look.fade * (cover - clamp(0.5 - (d + line))));
      }
    const [top, rise] = [cy - cap / 2, tall * 0.7];
    // A text that swaps rolls up out of the pill as the new one rolls in from below.
    const roll = (old: string | null, text: string, stroke: number, alpha: number, x: (width: number) => number) => {
      const put = (value: string, dy: number, a: number) => {
        const parts = typeset(value, x(typeset(value, 0, 0, cap, stroke).width), top + dy, cap, stroke).parts;
        paint(rgba, width, parts, 255, a * look.fade, body);
      };
      if (old === null) return put(text, 0, alpha);
      put(old, -rise * e, alpha * (1 - e));
      put(text, rise * (1 - e), alpha * e);
    };
    const swaps = (old: string | undefined, text: string) =>
      swap && old !== undefined && (swap.all || old !== text) ? old : null;
    roll(swaps(swap?.label, look.label), look.label, bold, 1, w => left + pad + (slot - w) / 2);
    const divider = left + pad + slot + gap;
    const rule = Math.max(0.5, tall * 0.012);
    paint(
      rgba,
      width,
      [{ from: [divider, cy - tall * 0.22], to: [divider, cy + tall * 0.22], r: rule }],
      255,
      0.3 * look.fade,
    );
    roll(swaps(swap?.clock, look.clock), look.clock, thin, 0.85, w => right - pad - w);
    return rgba;
  };
  let previous: { key: string; tile: Uint8Array } | null = null;
  const frame = (i: number) => {
    const look = looks[i];
    if (!look) return blank;
    const key = JSON.stringify(look, (_, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v));
    if (previous?.key !== key) previous = { key, tile: draw(look) };
    return previous.tile;
  };
  return { width, height, x: Math.round((videoWidth - width) / 2), y, count: times.length, frame };
}

/** Formats a UI-driver key name as a compact keycap label (e.g. "right" → "→", "ctrl+b" → "Ctrl+B"). */
export function formatKeycap(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const named: Record<string, string> = {
    right: "→",
    left: "←",
    up: "↑",
    down: "↓",
    enter: "Enter",
    return: "Enter",
    cr: "Enter",
    esc: "Esc",
    escape: "Esc",
    tab: "Tab",
    btab: "⇧Tab",
    backtab: "⇧Tab",
    space: "Space",
    backspace: "Bksp",
    bs: "Bksp",
    delete: "Del",
    del: "Del",
    home: "Home",
    end: "End",
    pageup: "PgUp",
    pgup: "PgUp",
    pagedown: "PgDn",
    pgdn: "PgDn",
  };
  const lower = trimmed.toLowerCase();
  if (lower in named) return named[lower];
  const parts = trimmed.split("+");
  if (parts.length > 1) {
    const keyPart = parts.pop()!;
    const keyLower = keyPart.toLowerCase();
    const keyText = named[keyLower] ?? (keyPart.length === 1 ? keyPart.toUpperCase() : keyPart);
    const mods = parts.map(mod => {
      switch (mod.toLowerCase()) {
        case "ctrl":
        case "control":
          return "Ctrl+";
        case "cmd":
        case "command":
        case "super":
        case "meta":
          return "⌘";
        case "alt":
        case "opt":
        case "option":
          return "⌥";
        case "shift":
          return "⇧";
        default:
          return `${mod}+`;
      }
    });
    return mods.join("") + keyText;
  }
  return trimmed;
}

/**
 * Renders bottom-right keycap pills for `key` events in a take: each press pops in
 * with a mint-green highlight border, collapses rapid identical repeats (e.g. `↓ ×3`),
 * holds briefly, and fades out. Returns null when the take has no key events.
 */
export function keystrokeTiles(
  take: Pick<Take, "keys" | "pointerLag">,
  times: number[],
  scale: number,
  [videoW, videoH]: [number, number],
  fps: number,
  speeds?: number[],
): (Layer & { x: number; y: number }) | null {
  const keyEvents = (take.keys ?? []).filter(k => k.kind === "key" && formatKeycap(k.value).length > 0);
  if (!keyEvents.length || !times.length) return null;

  const dt = 1000 / fps;
  const clock: number[] = [0];
  for (let i = 1; i < times.length; i++) {
    const wallDt = times[i] - times[i - 1];
    const pace = speeds?.[i] ?? 1;
    clock.push(clock[i - 1] + (wallDt > 0 ? wallDt / pace : dt));
  }
  const clockAt = (ms: number): number => {
    if (ms <= times[0]) return clock[0];
    if (ms >= times.at(-1)!) return clock.at(-1)!;
    let [lo, hi] = [0, times.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    const span = times[lo + 1] - times[lo];
    if (span <= 0) return clock[lo];
    return clock[lo] + ((ms - times[lo]) / span) * (clock[lo + 1] - clock[lo]);
  };

  const lag = take.pointerLag ?? 0;
  const repeatWindow = 550;
  const fadeIn = 110;
  const hold = 1050;
  const fadeOut = 240;
  const pulseMs = 360;
  const maxPills = 4;

  // Group rapid identical presses into one pill with an increasing count over time.
  interface Tap {
    t: number;
    count: number;
  }
  interface Pill {
    label: string;
    start: number;
    taps: Tap[];
    end: number;
  }
  const pills: Pill[] = [];
  for (const ev of keyEvents) {
    const label = formatKeycap(ev.value);
    const t = clockAt(ev.t + lag);
    const prev = pills.at(-1);
    if (prev && prev.label === label && t - prev.taps.at(-1)!.t <= repeatWindow) {
      prev.taps.push({ t, count: prev.taps.at(-1)!.count + 1 });
      prev.end = t + hold;
    } else {
      pills.push({ label, start: t, taps: [{ t, count: 1 }], end: t + hold });
    }
  }

  const accent: [number, number, number] = [...palette.colors.accent];
  const lineRgb: [number, number, number] = [...palette.colors.line];
  const pillBg: [number, number, number] = [...palette.colors.surface];
  const shadowRgb: [number, number, number] = [0, 0, 0];
  const fontSize = Math.round(19 * scale);
  const countFontSize = Math.round(14 * scale);
  const padX = Math.round(15 * scale);
  const padY = Math.round(9 * scale);
  const countGap = Math.round(6 * scale);
  const gap = Math.round(9 * scale);
  const radius = Math.round(9 * scale);
  const border = Math.max(1.25, 1.75 * scale);
  const shadowBlur = Math.round(8 * scale);
  const shadowDrop = Math.round(3 * scale);
  const margin = Math.round(24 * scale);
  const pad = Math.ceil(shadowBlur + shadowDrop + border + 2);
  const maxPillW = Math.round(220 * scale);
  const minPillW = Math.round(42 * scale);

  const labelBmps = new Map<string, TextBitmap | null>();
  const countBmps = new Map<number, TextBitmap | null>();
  let maxTextH = Math.round(20 * scale);
  for (const p of pills) {
    if (!labelBmps.has(p.label)) {
      const bmp = rasterizeText(p.label, rgbHex(palette.colors.strong), fontSize, true, maxPillW);
      labelBmps.set(p.label, bmp);
      if (bmp) maxTextH = Math.max(maxTextH, bmp.height);
    }
    for (const tap of p.taps) {
      if (tap.count > 1 && !countBmps.has(tap.count)) {
        const bmp = rasterizeText(`×${tap.count}`, rgbHex(palette.colors.accent), countFontSize, true, maxPillW);
        countBmps.set(tap.count, bmp);
      }
    }
  }

  const pillH = Math.max(Math.round(34 * scale), maxTextH + 2 * padY);
  const pillWidth = (label: string, count: number): number => {
    const lb = labelBmps.get(label);
    const cb = count > 1 ? countBmps.get(count) : null;
    const textW = (lb?.width ?? 0) + (cb ? countGap + cb.width : 0);
    return Math.max(minPillW, textW + 2 * padX);
  };

  interface ActivePill {
    label: string;
    count: number;
    alpha: number;
    pulse: number;
  }
  const looks: ActivePill[][] = [];
  let maxRowW = 0;
  for (let i = 0; i < times.length; i++) {
    const c = clock[i];
    const active: ActivePill[] = [];
    for (const p of pills) {
      if (c < p.start || c > p.end + fadeOut) continue;
      let latest = p.taps[0];
      for (const tap of p.taps) if (tap.t <= c) latest = tap;
      const inK = clamp((c - p.start) / fadeIn);
      const outK = c > p.end ? 1 - clamp((c - p.end) / fadeOut) : 1;
      const alpha = Math.round((1 - (1 - inK) ** 3) * outK ** 2 * 100) / 100;
      const pulse = Math.round(clamp(1 - (c - latest.t) / pulseMs) ** 2 * 10) / 10;
      if (alpha > 0.005) active.push({ label: p.label, count: latest.count, alpha, pulse });
    }
    const kept = active.slice(-maxPills);
    looks.push(kept);
    if (kept.length) {
      const rowW = kept.reduce((sum, item) => sum + pillWidth(item.label, item.count), 0) + gap * (kept.length - 1);
      if (rowW > maxRowW) maxRowW = rowW;
    }
  }
  if (maxRowW === 0) return null;

  const width = Math.min(videoW, Math.ceil(maxRowW + 2 * pad));
  const height = Math.min(videoH, Math.ceil(pillH + 2 * pad));
  const layerX = Math.max(0, videoW - margin - width + pad);
  const layerY = Math.max(0, videoH - margin - height + pad);
  const blank = new Uint8Array(width * height * 4);

  const pillCache = new Map<string, TextBitmap>();
  const renderPill = (label: string, count: number, pulse: number): TextBitmap => {
    const key = `${label}\0${count}\0${pulse}`;
    const cached = pillCache.get(key);
    if (cached) return cached;
    const pw = pillWidth(label, count);
    const bw = pw + 2 * pad;
    const bh = pillH + 2 * pad;
    const rgba = new Uint8Array(bw * bh * 4);
    const rx0 = pad;
    const ry0 = pad;
    const rx1 = pad + pw;
    const ry1 = pad + pillH;
    const r = Math.min(radius, pw / 2, pillH / 2);
    const borderRgb: [number, number, number] = [
      Math.round(lineRgb[0] + (accent[0] - lineRgb[0]) * pulse),
      Math.round(lineRgb[1] + (accent[1] - lineRgb[1]) * pulse),
      Math.round(lineRgb[2] + (accent[2] - lineRgb[2]) * pulse),
    ];
    const borderAlpha = 0.72 + 0.26 * pulse;
    for (let py = 0; py < bh; py++) {
      const inY = py > ry0 + r + border + 2 && py < ry1 - r - border - 2;
      for (let px = 0; px < bw; px++) {
        const o = (py * bw + px) * 4;
        if (inY && px > rx0 + r + border + 2 && px < rx1 - r - border - 2) {
          overRgb(rgba, o, pillBg, 0.94);
          continue;
        }
        const ds = roundedBox(px + 0.5, py + 0.5 - shadowDrop, rx0, ry0, rx1, ry1, r);
        if (ds > 0 && ds < shadowBlur) {
          const sa = 0.36 * clamp(1 - ds / shadowBlur) ** 2;
          overRgb(rgba, o, shadowRgb, sa);
        }
        const d = roundedBox(px + 0.5, py + 0.5, rx0, ry0, rx1, ry1, r);
        if (d < 0.5) overRgb(rgba, o, pillBg, 0.94 * clamp(0.5 - d));
        if (d > -border - 1 && d < 1) {
          const edge = clamp(0.5 - (Math.abs(d + border / 2) - border / 2));
          if (edge > 0) overRgb(rgba, o, borderRgb, borderAlpha * edge);
        }
      }
    }
    const lb = labelBmps.get(label);
    const cb = count > 1 ? countBmps.get(count) : null;
    const contentW = (lb?.width ?? 0) + (cb ? countGap + cb.width : 0);
    let tx = rx0 + Math.round((pw - contentW) / 2);
    if (lb) {
      blitRgba(rgba, bw, bh, lb, tx, ry0 + Math.round((pillH - lb.height) / 2));
      tx += lb.width + countGap;
    }
    if (cb) blitRgba(rgba, bw, bh, cb, tx, ry0 + Math.round((pillH - cb.height) / 2));
    const bmp = { width: bw, height: bh, rgba };
    pillCache.set(key, bmp);
    return bmp;
  };

  let previous: { key: string; tile: Uint8Array } | null = null;
  const frame = (i: number) => {
    const items = looks[i];
    if (!items.length) return blank;
    const key = items.map(item => `${item.label}:${item.count}:${item.alpha}:${item.pulse}`).join("|");
    if (previous?.key === key) return previous.tile;
    const out = new Uint8Array(width * height * 4);
    let right = width - pad;
    for (let k = items.length - 1; k >= 0; k--) {
      const item = items[k];
      const pw = pillWidth(item.label, item.count);
      const pill = renderPill(item.label, item.count, item.pulse);
      const src = item.alpha >= 0.995 ? pill : { ...pill, rgba: scaleAlpha(pill.rgba, item.alpha) };
      blitRgba(out, width, height, src, right - pw - pad, 0);
      right -= pw + gap;
    }
    previous = { key, tile: out };
    return out;
  };
  return { width, height, x: layerX, y: layerY, count: times.length, frame };
}

/** How many frames a video holds still at each end. */
function holdFrames(screen: Screen, fps: number): number {
  return Math.max(1, Math.round(screen.idle * fps));
}

/**
 * What each frame of a video shows: of kept frames grabbed at times, those
 * picks() shows at the paces then, held hold frames at real time at each end.
 */
export function shownFrames(times: number[], paces: PaceEvent[], hold: number): PaceEvent[] {
  const held = (t: number) => Array.from({ length: hold }, (): PaceEvent => ({ t, ...realTime }));
  const shown = picks(times.map(t => paceAt(paces, t).speed)).map(n => ({ ...paceAt(paces, times[n]), t: times[n] }));
  return [...held(times[0]), ...shown, ...held(times.at(-1)!)];
}

/**
 * The recording's frames a take spans, from the one nearest from to the
 * last at or before to. Frame k is the screen at start + k / fps, and the
 * recorder writes frames up to the stop, so one past to may not exist.
 */
export function takeFrames(from: number, to: number, start: number, fps: number): [first: number, last: number] {
  // Milliseconds times fps first: dividing first can land a frame a hair below its number.
  const at = (ms: number) => ((ms - start) * fps) / 1000;
  const first = Math.max(0, Math.round(at(from)));
  return [first, Math.max(first, Math.floor(at(to)))];
}

/**
 * The filter that cuts a recording to a video: its frames first to last
 * through each select that's given, held hold frames at each end. Frames
 * are numbered in a 1/fps time base, as an overlay's piped frames are:
 * setpts truncates N/fps/TB, which put some frames a tick early, in the
 * recording's milliseconds and even at 1/fps, and an overlay then showed
 * the picture meant for the frame before.
 */
export function cutFilter(first: number, last: number, selects: string[], hold: number, fps: number): string {
  return (
    `setpts=PTS-STARTPTS,trim=start_frame=${first}:end_frame=${last + 1},setpts=PTS-STARTPTS` +
    selects
      .filter(Boolean)
      .map(select => `,select='${select}'`)
      .join("") +
    `,settb=1/${fps},setpts=N,tpad=start=${hold}:start_mode=clone:stop=${hold}:stop_mode=clone,setpts=N`
  );
}

/**
 * Encodes the take: from record start to record stop, with every script's
 * time and at most idle between scripts, held idle at each end, and the
 * pointer drawn over it. Kept time plays at the speed commands' speeds, with
 * a badge while it's sped up; the holds stay at real time. Returns when each
 * of the video's frames was, in ms since the epoch.
 */
async function encode(
  dir: string,
  screen: Screen,
  out: string,
  take: Take,
  start: number,
  fps: number,
): Promise<number[]> {
  const raw = join(dir, "recording.mkv");
  const hold = holdFrames(screen, fps);
  const lead = Math.min(Math.floor(fps / 2), Math.floor(hold / 2));
  const frameAt = (ms: number) => Math.max(0, Math.round(((ms - start) / 1000) * fps));
  const timeAt = (frame: number) => start + (frame * 1000) / fps;
  const [first, last] = takeFrames(take.from, take.to, start, fps);
  const kept = keep(
    first,
    last,
    take.scripts.map(([a, b]) => [frameAt(a), frameAt(b)]),
    hold,
    lead,
  );
  // After the trim, frames count from first; runs of the rest are dropped.
  const drop: [number, number][] = [];
  for (let i = 0, f = first; f <= last; f++) {
    if (kept[i] === f) {
      i++;
      continue;
    }
    const n = f - first;
    if (drop.at(-1)?.[1] === n - 1) drop.at(-1)![1] = n;
    else drop.push([n, n]);
  }
  const select = drop.map(([a, b]) => `between(n,${a},${b})`).join("+");
  const grabbed = kept.map(timeAt);
  const fast = pick(grabbed.map(t => paceAt(take.paces, t).speed));
  const cut = cutFilter(first, last, [select && `not(${select})`, fast ?? ""], hold, fps);
  const frames = shownFrames(grabbed, take.paces, hold);
  const times = frames.map(frame => frame.t);
  const speeds = frames.map(frame => frame.speed);
  // Doubled pixels give each 2x2 chroma sample one color. Past H.264 level
  // 5.1's frame size, an MP4 keeps the screen's size, padded to even.
  const doubled = video(out) === "mp4" && screen.width * screen.height * 4 <= 4096 * 2304;
  const scale = doubled ? 2 : 1;
  const even = (n: number) => (video(out) === "mp4" ? 2 * Math.ceil(n / 2) : n);
  const size = doubled
    ? "scale=iw*2:ih*2:flags=neighbor"
    : video(out) === "mp4"
      ? "pad=ceil(iw/2)*2:ceil(ih/2)*2"
      : "null";
  const frameSize: [number, number] = [even(screen.width * scale), even(screen.height * scale)];
  const pointer = pointerTiles(take, times, scale, screen.cell[1], fps, speeds);
  const tile: Layer = { ...pointer, width: pointer.size, height: pointer.size };
  const highlight = highlightTiles(take.highlights ?? [], times, scale, frameSize, fps, speeds);
  const badge = fast
    ? badgeTiles(
        times,
        speeds,
        frames.map(frame => frame.place),
        screen.cell[1] * scale,
        frameSize,
        fps,
      )
    : null;
  const keys = keystrokeTiles(take, times, scale, frameSize, fps, speeds);
  // Stack active overlay layers into one RGBA pipe; composite highlight -> badge -> keys -> pointer.
  const extras: { name: string; layer: Layer; x: string; y: string }[] = [];
  if (highlight)
    extras.push({
      name: "highlight",
      layer: highlight,
      x: `'${perFrame(highlight.x, fps)}'`,
      y: `'${perFrame(highlight.y, fps)}'`,
    });
  if (badge)
    extras.push({
      name: "badge",
      layer: badge,
      x: String(badge.x),
      y: `'${perFrame(badge.y, fps)}'`,
    });
  if (keys)
    extras.push({
      name: "keys",
      layer: keys,
      x: String(keys.x),
      y: String(keys.y),
    });
  extras.push({
    name: "pointer",
    layer: tile,
    x: `'${perFrame(pointer.x, fps)}'`,
    y: `'${perFrame(pointer.y, fps)}'`,
  });
  let piped: Layer;
  let graph: string;
  if (extras.length === 1) {
    piped = tile;
    graph = `[0:v]${cut},${size}[screen];[screen][1:v]overlay=format=gbrp:eof_action=pass:x=${extras[0].x}:y=${extras[0].y}`;
  } else {
    const stacked = stack(extras.map(e => e.layer));
    piped = stacked;
    const splits = extras.map((_, i) => `[s${i}]`).join("");
    const crops = extras.map(
      (e, i) => `[s${i}]crop=${e.layer.width}:${e.layer.height}:0:${stacked.tops[i]}[${e.name}]`,
    );
    const chain: string[] = [`[1:v]split=${extras.length}${splits}`, ...crops, `[0:v]${cut},${size}[s_0]`];
    extras.forEach((e, i) => {
      const out = i + 1 < extras.length ? `[s_${i + 1}]` : "";
      chain.push(`[s_${i}][${e.name}]overlay=format=gbrp:eof_action=pass:x=${e.x}:y=${e.y}${out}`);
    });
    graph = chain.join(";");
  }
  const tiles = ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${piped.width}x${piped.height}`];
  await write(["-i", raw, ...tiles, "-framerate", String(fps), "-i", "pipe:0"], graph, out, dir, piped);
  return times;
}

/** Where a video's timeline goes: demo.mp4's is demo.timeline.json. */
export function timelinePath(out: string): string {
  return out.replace(/(\.[^./]+)?$/, ".timeline.json");
}

/** A timeline entry, at t seconds into the video (its frame t * fps). */
export type Moment =
  | { t: number; type: "move"; x: number; y: number }
  | { t: number; type: "press" | "release"; button: string; x: number; y: number }
  | { t: number; type: "scroll"; dy: number; x: number; y: number }
  | { t: number; type: "shape"; shape: string }
  | { t: number; type: "key" | "type" | "paste" | "open"; value: string }
  | { t: number; end: number; type: "step"; command: string; cell?: [number, number] };

/**
 * What happened in a video and when: the pointer's moves, buttons and
 * wheel in the screen's pixels, the shapes Ghostty gave it, the keys, and
 * each script command. A moment in time the video cut lands on the frame
 * shown in its place.
 */
export function timeline(take: Take, times: number[], fps: number, screen: Screen, out: string) {
  // The closing hold repeats the last frame kept; a moment there lands on that frame, before the hold.
  const lastKept = times.length - 1 - holdFrames(screen, fps);
  const frame = (ms: number) => {
    let [lo, hi] = [0, times.length - 1];
    // Before the first frame kept, as the take began: that frame, after the opening hold.
    ms = Math.max(ms, times[0]);
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    return Math.min(lo, lastKept);
  };
  const at = (ms: number) => Math.round((frame(ms) / fps) * 1000) / 1000;
  const px = (v: number) => Math.round(v * 10) / 10;
  const inside = (ms: number) => ms >= take.from && ms <= take.to;
  // Where the pointer rested as the take began, as a move there.
  const lag = take.pointerLag ?? 0;
  const shapeLag = Math.round(lag * 0.4);
  const shifted = (ms: number, offset: number) => (offset > 0 && ms >= take.from ? Math.min(take.to, ms + offset) : ms);
  const rest = take.pointer.findLast(e => e.t < take.from);
  const pointer: PointerEvent[] = [
    ...(rest ? [{ t: take.from, x: rest.x, y: rest.y, action: "move" as const }] : []),
    ...take.pointer.filter(e => inside(e.t)).map(e => ({ ...e, t: shifted(e.t, lag) })),
  ];
  const moments: Moment[] = [
    ...pointer.map((e): Moment => {
      const [t, x, y] = [at(e.t), px(e.x), px(e.y)];
      switch (e.action) {
        case "move":
          return { t, type: "move", x, y };
        case "scroll":
          return { t, type: "scroll", dy: e.dy ?? 0, x, y };
        default:
          return { t, type: e.action, button: e.button ?? "left", x, y };
      }
    }),
    ...take.shapes
      .filter(e => e.t <= take.to)
      .map((e): Moment => ({
        t: at(Math.max(shifted(e.t, shapeLag), take.from)),
        type: "shape",
        shape: e.name ?? "default",
      })),
    ...take.keys.filter(e => inside(e.t)).map((e): Moment => ({ t: at(e.t), type: e.kind, value: e.value })),
    ...take.opens.filter(e => inside(e.t)).map((e): Moment => ({ t: at(e.t), type: "open", value: e.target })),
    ...take.steps
      .filter(e => inside(e.t))
      .map((e): Moment => ({ t: at(e.t), end: at(e.end), type: "step", command: e.command.join(" "), cell: e.cell })),
  ];
  moments.sort((a, b) => a.t - b.t);
  return {
    video: out,
    fps,
    duration: Math.round((times.length / fps) * 1000) / 1000,
    screen: {
      width: screen.width,
      height: screen.height,
      cols: screen.cols,
      rows: screen.rows,
      cell: screen.cell,
      padding: screen.padding,
    },
    events: moments,
  };
}

/**
 * Writes a video from a filter graph whose last chain is left open. The graph
 * goes through a file: a long take's pointer outgrows a command-line argument.
 */
async function write(inputs: string[], graph: string, out: string, dir: string, frames: Frames | null): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  const file = join(dir, "graph.txt");
  const run = (filters: string, map: string[]) => {
    writeFileSync(file, filters);
    return ffmpeg([...inputs, graphOption(), file, ...map], frames);
  };
  try {
    switch (video(out)) {
      case "mp4":
        await run(`${graph},format=yuv420p[v]`, [
          ...["-map", "[v]", "-c:v", "libx264", "-preset", "slow", "-crf", "18"],
          ...["-movflags", "+faststart", "-an", out],
        ]);
        return;
      case "gif": {
        // No dithering: text keeps solid edges.
        const palette = join(dir, "palette.png");
        await run(`${graph},palettegen[p]`, ["-map", "[p]", palette]);
        inputs = [...inputs, "-i", palette];
        const index = inputs.filter(arg => arg === "-i").length - 1;
        await run(`${graph}[v];[v][${index}:v]paletteuse=dither=none:diff_mode=rectangle[o]`, ["-map", "[o]", out]);
        rmSync(palette, { force: true });
        return;
      }
      case null:
        throw Error(`${out} is not an .mp4 or .gif`);
    }
  } finally {
    rmSync(file, { force: true });
  }
}
