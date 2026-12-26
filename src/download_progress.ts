//! Active remote file downloads: tracks byte progress, elapsed time,
//! smoothed transfer speed, and ETA, rendered as a compact tqdm-style
//! fixed-grid status bar chip (`↓  42% ▰▰▱▱▱▱ 20/48M [00:04<00:05,  5.0M/s] name`).
import { Rect } from "./layout";
import * as palette from "./palette";
import * as text from "./text";

/** Sliding window used to compute transfer speed and ETA. */
export const window_ms = 3000;
/** Minimum elapsed time before speed and ETA are shown, avoiding start-up spikes. */
export const min_sample_ms = 250;
/** Minimum spacing between stored speed samples inside the window. */
const sample_gap_ms = 100;
/** Time without new bytes before a transfer is considered stalled (0B/s, no ETA). */
export const stall_ms = 4000;
/** Minimum interval between chunk-driven redraw notifications. */
export const redraw_ms = 150;
/** Periodic frame refresh while a transfer is active so elapsed/speed/ETA stay current. */
export const tick_ms = 500;
const max_eta_seconds = 99 * 3600;
const bar_cells = 6;
/** Fixed column widths inside the bracketed stats so fluctuating values never shake the bar. */
export const speed_width = 7;
export const clock_width = 5;

let chip_text = "",
  chip_strong = "",
  chip_muted = "",
  chip_accent = "",
  chip_track = "",
  chip_frame = "";
palette.derived(() => {
  chip_text = new palette.Style({ fg: "text", bg: "selected" }).sgr();
  chip_strong = new palette.Style({ fg: "strong", bg: "selected", bold: true }).sgr();
  chip_muted = new palette.Style({ fg: "muted", bg: "selected" }).sgr();
  chip_accent = new palette.Style({ fg: "accent", bg: "selected" }).sgr();
  chip_track = new palette.Style({ fg: "faint", bg: "selected" }).sgr();
  chip_frame = new palette.Style({ fg: "faint", bg: "selected" }).sgr();
});

interface Sample {
  at: number;
  bytes: number;
}
interface Transfer {
  readonly id: number;
  readonly name: string;
  received: number;
  total: number | null;
  readonly started: number;
  last_progress: number;
  samples: Sample[];
}
export interface Snapshot {
  name: string;
  received: number;
  total: number | null;
  /** Additional concurrent transfers besides the shown one. */
  extra: number;
  /** Seconds elapsed since the transfer started. */
  elapsed: number;
  /** Bytes per second, or null while warming up. */
  speed: number | null;
  /** Estimated remaining seconds (0 when complete), or null when speed is unknown or stalled. */
  eta: number | null;
}

export class Tracker {
  private next_id = 0;
  private transfers: Transfer[] = [];
  private last_notify = -Infinity;

  get active(): boolean {
    return this.transfers.length > 0;
  }
  start(raw_name: string, now = Date.now()): number {
    const id = ++this.next_id;
    const name = raw_name.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim() || "file";
    this.transfers.push({ id, name, received: 0, total: null, started: now, last_progress: now, samples: [] });
    this.last_notify = now;
    return id;
  }
  /** Records progress for `id`. Returns true when the viewer should redraw now. */
  update(id: number, received: number, total: number, now = Date.now()): boolean {
    const transfer = this.transfers.find(entry => entry.id === id);
    if (!transfer) return false;
    const size = Math.max(0, total);
    const first = transfer.total === null;
    const clamped = Math.max(transfer.received, Math.min(size, Math.max(0, received)));
    const advanced = clamped > transfer.received;
    transfer.total = size;
    transfer.received = clamped;
    if (first) {
      transfer.samples = [{ at: now, bytes: clamped }];
      transfer.last_progress = now;
    } else if (advanced) {
      transfer.last_progress = now;
      const samples = transfer.samples;
      if (samples.length >= 2 && now - samples[samples.length - 2].at < sample_gap_ms) {
        samples[samples.length - 1] = { at: now, bytes: clamped };
      } else {
        samples.push({ at: now, bytes: clamped });
      }
      while (samples.length > 2 && samples[1].at <= now - window_ms) samples.shift();
    }
    if (first || clamped >= size || now - this.last_notify >= redraw_ms) {
      this.last_notify = now;
      return true;
    }
    return false;
  }
  finish(id: number): boolean {
    const index = this.transfers.findIndex(entry => entry.id === id);
    if (index < 0) return false;
    this.transfers.splice(index, 1);
    return true;
  }
  snapshot(now = Date.now()): Snapshot | null {
    if (this.transfers.length === 0) return null;
    const current = this.transfers[this.transfers.length - 1];
    const elapsed = Math.max(0, (now - current.started) / 1000);
    let speed: number | null = null;
    let eta: number | null = null;
    if (current.total !== null && current.samples.length > 0) {
      if (current.received >= current.total) {
        const base = current.samples[0];
        const span_ms = current.last_progress - base.at;
        const moved = current.received - base.bytes;
        if (span_ms >= min_sample_ms && moved > 0) {
          speed = (moved * 1000) / span_ms;
        } else {
          const total_ms = current.last_progress - current.started;
          if (total_ms >= min_sample_ms && current.received > 0) speed = (current.received * 1000) / total_ms;
        }
        eta = 0;
      } else if (now - current.last_progress >= stall_ms) {
        speed = 0;
      } else if (current.received > 0) {
        let base = current.samples[0];
        for (let i = 1; i < current.samples.length; i++) {
          if (current.samples[i].at <= now - window_ms) base = current.samples[i];
          else break;
        }
        const span_ms = now - base.at;
        if (span_ms >= min_sample_ms) {
          const moved = current.received - base.bytes;
          speed = Math.max(0, (moved * 1000) / span_ms);
          const remaining = Math.max(0, current.total - current.received);
          if (speed >= 1) {
            const seconds = remaining / speed;
            if (seconds <= max_eta_seconds) eta = seconds;
          }
        }
      }
    }
    return {
      name: current.name,
      received: current.received,
      total: current.total,
      extra: this.transfers.length - 1,
      elapsed,
      speed,
      eta,
    };
  }
}

/** Compact byte unit (`0B`, `512B`, `1.5K`, `128K`, `5.0M`, `124M`, `1.2G`) that
 * keeps speed cells within 7 columns (` 5.0M/s`, `12.4M/s`, ` 124M/s`, ` 850K/s`). */
export function formatBytes(bytes: number): string {
  const n = Math.max(0, bytes);
  if (n < 1024) return `${Math.round(n)}B`;
  if (n < 1024 * 1024) {
    const k = n / 1024;
    return `${k < 10 ? k.toFixed(1) : Math.round(k)}K`;
  }
  if (n < 1024 * 1024 * 1024) {
    const m = n / (1024 * 1024);
    return `${m < 100 ? m.toFixed(1) : Math.round(m)}M`;
  }
  const g = n / (1024 * 1024 * 1024);
  return `${g < 10 ? g.toFixed(1) : Math.round(g)}G`;
}
/** Formats `received/total` in `total`'s compact unit (` 7/48M`, `39/48M`,
 * `4.2/8.5M`, `256/512K`) with `received` padded to `total`'s width so the
 * slash and total never shift as bytes grow. */
export function formatPair(received: number, total: number): { current: string; rest: string } {
  const r = Math.max(0, received);
  const t = Math.max(0, total);
  if (t < 1024) {
    const tot = String(Math.round(t));
    return { current: String(Math.round(r)).padStart(tot.length), rest: `/${tot}B` };
  }
  if (t < 1024 * 1024) {
    const digits = t < 10 * 1024 ? 1 : 0;
    const tot = (t / 1024).toFixed(digits);
    return { current: (r / 1024).toFixed(digits).padStart(tot.length), rest: `/${tot}K` };
  }
  if (t < 1024 * 1024 * 1024) {
    const digits = t < 10 * 1024 * 1024 ? 1 : 0;
    const tot = (t / (1024 * 1024)).toFixed(digits);
    return { current: (r / (1024 * 1024)).toFixed(digits).padStart(tot.length), rest: `/${tot}M` };
  }
  const tot = (t / (1024 * 1024 * 1024)).toFixed(1);
  return { current: (r / (1024 * 1024 * 1024)).toFixed(1).padStart(tot.length), rest: `/${tot}G` };
}
export function formatSpeed(bytes_per_sec: number): string {
  return `${formatBytes(bytes_per_sec)}/s`;
}
/** Fixed 5-column clock across every supported duration (`00:00`..`59:59`,
 * `1h00m`..`9h59m`, `10h00`..`99h59`) so elapsed and ETA never shift width. */
function formatDuration(total_seconds: number): string {
  const s = Math.max(0, Math.min(max_eta_seconds, total_seconds));
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const mm = String(m).padStart(2, "0");
  return h < 10 ? `${h}h${mm}m` : `${h}h${mm}`;
}
/** Elapsed clock (`00:00`, `00:04`, `01:05`, `1h01m`). */
export function formatElapsed(seconds: number): string {
  return formatDuration(Math.floor(Math.max(0, seconds)));
}
/** Remaining clock (`00:00` when done, `00:01`+ while bytes remain). */
export function formatEta(seconds: number): string {
  return formatDuration(seconds <= 0 ? 0 : Math.max(1, Math.ceil(seconds)));
}
/** Shortens a filename to fit `room` display columns, keeping its extension when reasonable. */
export function shortenName(name: string, room: number): string {
  if (text.displayWidth(name) <= room) return name;
  if (room <= 0) return "";
  if (room === 1) return "…";
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const ext = name.slice(dot);
    const ext_w = text.displayWidth(ext);
    if (ext_w <= 8 && ext_w + 2 < room) {
      const stem = text.clipped(name.slice(0, dot), room - ext_w - 1);
      if (stem.length > 0) return `${stem}…${ext}`;
    }
  }
  return text.ellipsis(name, room);
}

function alignRight(value: string, width: number): string {
  const fit = text.ellipsis(value, width);
  return " ".repeat(Math.max(0, width - text.displayWidth(fit))) + fit;
}

interface Tier {
  bar: boolean;
  pair: boolean;
  elapsed: boolean;
  eta: boolean;
  speed: boolean;
  min_name: number;
}
const tiers: readonly Tier[] = [
  { bar: true, pair: true, elapsed: true, eta: true, speed: true, min_name: 20 },
  { bar: true, pair: false, elapsed: true, eta: true, speed: true, min_name: 18 },
  { bar: true, pair: false, elapsed: false, eta: true, speed: true, min_name: 16 },
  { bar: false, pair: false, elapsed: false, eta: true, speed: true, min_name: 12 },
  { bar: false, pair: false, elapsed: false, eta: true, speed: true, min_name: 8 },
  { bar: false, pair: false, elapsed: false, eta: false, speed: true, min_name: 8 },
];

/** Formats the tqdm-style single-line fixed-grid body (without surrounding chip spaces) and its width. */
export function formatLine(snap: Snapshot, room: number): { styled: string; width: number } | null {
  if (room < 4) return null;
  const extra = snap.extra > 0 ? ` (+${snap.extra})` : "";
  const extra_w = text.displayWidth(extra);
  if (snap.total === null) {
    const name_room = room - 3 - extra_w;
    if (name_room >= 1) {
      const name = shortenName(snap.name, name_room);
      const styled = `${chip_accent}↓ ${chip_strong}${name}${chip_muted}…${extra}`;
      return { styled, width: 2 + text.displayWidth(name) + 1 + extra_w };
    }
    const clipped = text.ellipsis(`↓ ${snap.name}…${extra}`, room);
    return { styled: chip_text + clipped, width: text.displayWidth(clipped) };
  }

  const percent = snap.total > 0 ? Math.min(100, Math.floor((snap.received * 100) / snap.total)) : 100;
  const filled = Math.floor((bar_cells * percent) / 100);
  const bar_styled = chip_accent + "▰".repeat(filled) + chip_track + "▱".repeat(bar_cells - filled);
  const pct_text = `${String(percent).padStart(3)}%`;

  const pair = formatPair(snap.received, snap.total);
  const pair_w = text.displayWidth(pair.current) + text.displayWidth(pair.rest);
  const pair_styled = `${chip_text}${pair.current}${chip_muted}${pair.rest}`;

  const elapsed_raw = formatElapsed(snap.elapsed);
  const elapsed_padded = alignRight(elapsed_raw, Math.max(clock_width, text.displayWidth(elapsed_raw)));
  const elapsed_w = text.displayWidth(elapsed_padded);

  const eta_raw = snap.eta === null ? "--:--" : formatEta(snap.eta);
  const eta_padded = alignRight(eta_raw, Math.max(clock_width, text.displayWidth(eta_raw)));
  const eta_w = text.displayWidth(eta_padded);

  const speed_raw = snap.speed === null ? "—" : formatSpeed(snap.speed);
  const speed_padded = alignRight(speed_raw, speed_width);
  const speed_styled = (snap.speed === null ? chip_muted : chip_text) + speed_padded;

  const full_name_w = text.displayWidth(snap.name);

  for (const tier of tiers) {
    // Bracketed tqdm group: `[00:04<00:05,  5.0M/s]`, `[00:05,  5.0M/s]`, or `[ 5.0M/s]`
    let bracket_w = 0;
    let bracket_styled = "";
    if (tier.eta || tier.speed) {
      let inner_w = 0;
      let inner_styled = "";
      if (tier.elapsed && tier.eta) {
        inner_styled += `${chip_muted}${elapsed_padded}${chip_frame}<${snap.eta === null ? chip_muted : chip_text}${eta_padded}`;
        inner_w += elapsed_w + 1 + eta_w;
      } else if (tier.eta) {
        inner_styled += `${snap.eta === null ? chip_muted : chip_text}${eta_padded}`;
        inner_w += eta_w;
      }
      if (tier.speed) {
        if (inner_w > 0) {
          inner_styled += `${chip_frame}, `;
          inner_w += 2;
        }
        inner_styled += speed_styled;
        inner_w += speed_width;
      }
      bracket_styled = `${chip_frame}[${inner_styled}${chip_frame}]`;
      bracket_w = inner_w + 2;
    }

    // Classic tqdm order: stats pinned on the left, filename at the right.
    let prefix_w = 2 + 4; // "↓ " + " 42%"
    if (tier.bar) prefix_w += 1 + bar_cells;
    if (tier.pair) prefix_w += 1 + pair_w;
    if (bracket_w > 0) prefix_w += 1 + bracket_w;

    const name_room = room - prefix_w - 1 - extra_w;
    if (name_room < Math.min(full_name_w, tier.min_name)) continue;
    const name = shortenName(snap.name, name_room);
    const name_w = text.displayWidth(name);
    let styled = `${chip_accent}↓ ${chip_strong}${pct_text}`;
    if (tier.bar) styled += `${chip_text} ${bar_styled}`;
    if (tier.pair) styled += `${chip_text} ${pair_styled}`;
    if (bracket_w > 0) styled += `${chip_text} ${bracket_styled}`;
    styled += `${chip_text} ${chip_strong}${name}` + (extra ? `${chip_muted}${extra}` : "");
    return { styled, width: prefix_w + 1 + name_w + extra_w };
  }

  const fallback = text.ellipsis(`↓ ${percent}% ${snap.name}${extra}`, room);
  return { styled: chip_text + fallback, width: text.displayWidth(fallback) };
}

/** Draws the compact tqdm-style download progress bar on the bottom status row,
 * dodging to the bottom-right corner when the pointer covers it. */
export function draw(
  w: text.Writer,
  state: Tracker,
  width: number,
  height: number,
  pointer: { x: number; y: number } | null,
  left = 0,
  now = Date.now(),
): Rect | null {
  const snap = state.snapshot(now);
  if (!snap || width - left < 6 || height === 0) return null;
  const formatted = formatLine(snap, width - left - 2);
  if (!formatted) return null;
  const chip_width = formatted.width + 2;
  const covered = pointer !== null && pointer.y === height - 1 && pointer.x >= left && pointer.x < left + chip_width;
  const x = covered ? Math.max(left, width - chip_width) : left;
  w.write(`\x1b[${height};${x + 1}H\x1b]8;;\x1b\\${chip_text} ${formatted.styled}${chip_text} \x1b[0m`);
  return new Rect(x, height - 1, chip_width, 1);
}
