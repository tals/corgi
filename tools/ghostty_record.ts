/**
 * Records a ghostty-host's frames losslessly at a steady rate, for
 * ghostty_video.ts. Each tick holds the latest frame Ghostty drew before it,
 * so the recording's frame k is the screen at start + k / FPS:
 *
 *   bun tools/ghostty_record.ts SOCKET FPS OUT.mkv
 *
 * Prints {"start": ms since the epoch} once its first frame is written. On
 * SIGINT it takes the frames Ghostty drew before then that are still on their
 * way, up to the latest one, fills the ticks up to then, closes the file and
 * exits. On SIGTERM it ends ffmpeg and exits.
 */
import type { FileSink } from "bun";
import * as ghostty_host from "./ghostty_host";

/** How late a frame may arrive and still land on its own tick. */
const LATENESS = 200;
/** How long a stop waits at most for the frames drawn before it. */
const GIVE_UP = 3000;
/** How many ticks to buffer before flushing to ffmpeg. */
const FLUSH_EVERY = 15;
/** Upper bound on queued raw RGBA frames waiting for ffmpeg, in bytes. */
const MAX_PENDING_BYTES = 128 * 1024 * 1024;

const [socket, rate, out] = process.argv.slice(2);
const fps = Number(rate);
if (!socket || !out || !Number.isInteger(fps) || fps < 1 || fps > 120) {
  console.error("usage: ghostty_record.ts SOCKET FPS OUT.mkv");
  process.exit(2);
}
const host = new ghostty_host.Host(socket);
const stopping = new AbortController();
let stopAt: number | null = null;
/** The latest frame Ghostty had drawn at the stop, and the latest one recorded. */
let lastSeq: number | null = null;
let recorded = 0;
process.on("SIGINT", () => {
  if (stopAt !== null) return;
  stopAt = Date.now();
  // The frames drawn before the stop may still be on their way, or waiting
  // behind a slow encode: the stream ends once the latest of them is in, or a
  // frame drawn after the stop arrives.
  void host.latestFrame().then(
    seq => {
      lastSeq = seq;
      if (recorded >= seq) stopping.abort();
    },
    () => stopping.abort(),
  );
  setTimeout(() => stopping.abort(), GIVE_UP);
});

/** A frame's pixels without row padding. */
function pack(pixels: Uint8Array, width: number, height: number, stride: number): Uint8Array {
  if (stride === width * 4) return pixels;
  const packed = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) packed.set(pixels.subarray(y * stride, y * stride + width * 4), y * width * 4);
  return packed;
}

// The screen as it is now, which may have been drawn long before.
const first = await host.request("GET", "/frame");
if (!first.ok) throw Error(`ghostty-host /frame: ${first.status}`);
const header = (name: string) => Number(first.headers.get(`x-frame-${name}`));
const [width, height] = [header("width"), header("height")];
let current = pack(new Uint8Array(await first.arrayBuffer()), width, height, header("stride"));
const seq = first.headers.get("x-frame-seq") ?? "0";
recorded = Number(seq);

const ffmpeg = Bun.spawn(
  [
    ...["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"],
    ...["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`, "-framerate", String(fps)],
    ...["-i", "pipe:0", "-c:v", "libx264rgb", "-preset", "ultrafast", "-qp", "0", out],
  ],
  { stdin: "pipe", stdout: "ignore", stderr: "inherit" },
);
// Ended from outside: ffmpeg goes too, rather than writing on unwatched.
process.on("SIGTERM", () => {
  ffmpeg.kill("SIGTERM");
  void ffmpeg.exited.then(() => process.exit(1));
});
const sink = ffmpeg.stdin as FileSink;
const start = Date.now();
let ticks = 0;

/** Writes the current frame for every tick before (or, with through, at) t. */
async function fill(t: number, through = false) {
  let written = 0;
  while (through ? start + (ticks * 1000) / fps <= t : start + (ticks * 1000) / fps < t) {
    sink.write(current);
    ticks++;
    if (++written % FLUSH_EVERY === 0) await sink.flush();
  }
  if (written % FLUSH_EVERY !== 0) await sink.flush();
}

// Decouple reading /frames from ffmpeg writes so short bursts never stall the
// host socket, idle ticks never run ahead of queued frames, and sustained slow
// encodes stay within MAX_PENDING_BYTES via same-tick coalescing + backpressure.
const frameBytes = Math.max(1, width * height * 4);
const maxPending = Math.max(2, Math.floor(MAX_PENDING_BYTES / frameBytes));
const tickOf = (t: number) => Math.floor(((t - start) * fps) / 1000);
const pending: { time: number; pixels: Uint8Array }[] = [];
let pumping: Promise<void> | null = null;
let pumpError: unknown = null;
let wakeReader: (() => void) | null = null;
const notifyReader = () => {
  if (wakeReader && (pending.length < maxPending || stopping.signal.aborted || pumpError !== null)) {
    const wake = wakeReader;
    wakeReader = null;
    wake();
  }
};
const failPump = (error: unknown) => {
  if (pumpError === null) pumpError = error;
  pending.length = 0;
  stopping.abort();
  notifyReader();
};
stopping.signal.addEventListener("abort", notifyReader);
function pump(): Promise<void> {
  if (pumping) return pumping;
  if (pumpError !== null) return Promise.resolve();
  pumping = (async () => {
    while (pending.length && pumpError === null) {
      const next = pending.shift()!;
      notifyReader();
      await fill(next.time);
      current = next.pixels;
    }
  })()
    .catch(failPump)
    .finally(() => {
      pumping = null;
      notifyReader();
      if (pending.length && pumpError === null) void pump();
    });
  return pumping;
}

await fill(start, true);
console.log(JSON.stringify({ start }));
// An idle screen draws nothing; ticks still go out while it holds, but only
// once every queued frame has been written.
let idleTimer: Timer | null = null;
let alive = true;
const scheduleIdle = () => {
  if (!alive || pumpError !== null) return;
  idleTimer = setTimeout(async () => {
    if (!alive || pumpError !== null) return;
    if (!pending.length && !pumping) {
      const due = Math.min(Date.now() - LATENESS, stopAt ?? Infinity);
      pumping = fill(due, true)
        .catch(failPump)
        .finally(() => {
          pumping = null;
          notifyReader();
          if (pending.length && pumpError === null) void pump();
        });
      await pumping;
    }
    scheduleIdle();
  }, LATENESS);
};
scheduleIdle();

try {
  const stream = await host.request("GET", `/frames?after=${seq}`, undefined, stopping.signal);
  const reader = stream.body!.getReader();
  const head = new Uint8Array(ghostty_host.FRAME_HEADER);
  let [have, got] = [0, 0];
  let frame: ghostty_host.FrameHeader | null = null;
  let pixels = new Uint8Array(0);
  stream: for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (let i = 0; i < value.length;) {
      if (!frame) {
        const n = Math.min(head.length - have, value.length - i);
        head.set(value.subarray(i, i + n), have);
        [have, i] = [have + n, i + n];
        if (have < head.length) continue;
        frame = ghostty_host.frameHeader(head);
        if (!frame) throw Error("ghostty-host sent something other than a GCF1 frame");
        [pixels, have, got] = [new Uint8Array(frame.bytes), 0, 0];
        continue;
      }
      const n = Math.min(frame.bytes - got, value.length - i);
      pixels.set(value.subarray(i, i + n), got);
      [got, i] = [got + n, i + n];
      if (got < frame.bytes) continue;
      const done = frame;
      frame = null;
      // Drawn after the stop: everything before it is in.
      if (stopAt !== null && done.time > stopAt) {
        stopping.abort();
        break stream;
      }
      // A frame of another size can't go into this recording.
      if (done.width === width && done.height === height) {
        const entry = { time: done.time, pixels: pack(pixels, width, height, done.stride) };
        const last = pending.at(-1);
        if (last && tickOf(last.time) === tickOf(done.time)) {
          pending[pending.length - 1] = entry;
        } else {
          while (pending.length >= maxPending && !stopping.signal.aborted && pumpError === null) {
            const waiter = new Promise<void>(resolve => (wakeReader = resolve));
            void pump();
            await waiter;
          }
          if (stopping.signal.aborted || pumpError !== null) break stream;
          pending.push(entry);
        }
        void pump();
      }
      recorded = done.seq;
      if (lastSeq !== null && recorded >= lastSeq) {
        stopping.abort();
        break stream;
      }
    }
  }
} catch (error) {
  if (!stopping.signal.aborted) {
    console.error(`ghostty_record: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
alive = false;
if (idleTimer) clearTimeout(idleTimer);
while ((pumping || pending.length) && pumpError === null) await (pumping ?? pump());
if (pumpError === null) {
  try {
    await fill(stopAt ?? Date.now(), true);
    await sink.end();
  } catch (error) {
    failPump(error);
  }
}
if (pumpError !== null) {
  console.error(`ghostty_record: ${(pumpError as Error).message}`);
  process.exitCode = 1;
}
const code = await ffmpeg.exited;
process.exit(code || (process.exitCode as number) || 0);
